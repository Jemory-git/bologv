/**
 * 会话管理器：唯一挂进 Cordis 的会话服务。
 *
 * 两类访问严格分开：
 *   - 摘要 / 历史读取：只读文件，不创建实例、不持写者锁
 *   - 运行时：按需加载实例（Session + store），并维护 per-session 单飞锁
 *
 * 实例生命周期：切换活跃会话时加载目标、释放上一个空闲实例；
 * 运行中的实例保留到本轮结束（finishRun），避免后台任务失去写入通道。
 */

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { PluginObject } from '@pkg/cordis'
import { LOG_SERVICE_NAME } from '@pkg/log/types.ts'
import type { LogService, ModelCallLogs, ScopedLog } from '@pkg/log/types.ts'
import { jsonlStore } from './stores/jsonl.ts'
import { readSessionMeta, writeSessionMeta } from './meta.ts'
import { factsFromEvents, readLogEvents, readSessionFacts } from './facts.ts'
import { handoffChain } from './handoff.ts'
import { createSession, awaitSessionReady } from './session.ts'
import { assertSessionId, isValidSessionId } from './id.ts'
import type { ReasoningMeta, SessionEvent, SessionFacts, SessionManager, Session } from './types.ts'
import { SESSION_MANAGER_SERVICE_NAME } from './types.ts'

interface InternalEntry {
  session: Session
  /** 存储加载（含取得写者锁）的就绪 Promise；未就绪前不得追加事件。 */
  ready: Promise<void>
  running: boolean
}

/** 会话 id 生成：conv-{timestamp36}-{rand6}，时间戳保证按创建时间倒序。 */
function genSessionId(): string {
  const ts = Date.now().toString(36)
  const rand = Math.random().toString(36).slice(2, 8)
  return `conv-${ts}-${rand}`
}

/** 会话暂存目录名：与 meta.json、事件日志同处一个会话目录下。 */
const SCRATCH_DIR_NAME = 'scratch'

/** 思考全文目录名：与事件日志并列，事件里只存摘要。 */
const REASONING_DIR_NAME = 'reasoning'

/** 会话级 HTTP 调用日志文件名：fetch 层写 method / url / 耗时 / 预览。 */
const HTTP_LOG_FILE = 'http.log'

/** 会话级模型日志文件名：分发器写请求 body 与解码结果（base64 折叠）。 */
const MODEL_LOG_FILE = 'model.log'

/** 随会话实例生命周期打开 / 关闭的全部会话级日志文件。 */
const SESSION_LOG_FILES = [HTTP_LOG_FILE, MODEL_LOG_FILE] as const

/** 日志服务不可用时的占位句柄：所有方法 no-op，调用方无需判空，模型调用照常进行。 */
const NOOP_LOG: ScopedLog = {
  debug() {},
  info() {},
  warn() {},
  error() {},
}

/** 日志服务不可用时的两路占位句柄。 */
const NOOP_LOGS: ModelCallLogs = { http: NOOP_LOG, model: NOOP_LOG }

/** 思考文件名由轮次与步号推导，事件因此不必携带存储路径。 */
function reasoningFileName(turn: number, step: number): string {
  return `${turn}-${step}.txt`
}

/** 折叠行摘要：取首个非空行，超长截断，避免把整段思考塞进 JSONL。 */
function reasoningPreview(text: string): string {
  const line = text.split('\n').map((item) => item.trim()).find((item) => item !== '') ?? ''
  return line.length > 80 ? `${line.slice(0, 80)}…` : line
}

/** 路径归一：相对路径按工作目录展开；Windows 文件系统忽略大小写，比较时一并小写。 */
function normalizePath(workingDir: string, input: string): string {
  const absolute = isAbsolute(input) ? resolve(input) : resolve(workingDir, input)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

export interface SessionManagerConfig {
  /** 会话根目录（每个会话一个子目录）。 */
  sessionsRoot: string
  /** 初始活跃会话 id；不存在时会被自动创建。 */
  initialActiveId?: string
}

export const sessionManagerPlugin: PluginObject = {
  name: 'session-manager',
  async apply(ctx, config) {
    const { sessionsRoot, initialActiveId } = (config ?? {}) as unknown as SessionManagerConfig
    if (typeof sessionsRoot !== 'string' || sessionsRoot === '') {
      throw new Error('session-manager: 缺少必需的配置项 sessionsRoot')
    }
    await mkdir(sessionsRoot, { recursive: true })

    const entries = new Map<string, InternalEntry>()
    let activeId: string | null = null

    // 所有 Session 共用的 onEvent — emit 到 Cordis root
    const emitSessionEvent = (event: SessionEvent) => {
      ctx.emit('session/event', event)
    }

    /** 本会话某日志文件的绝对路径；与会话事件日志 v1.jsonl 同目录。 */
    const sessionLogPath = (id: string, fileName: string): string => join(sessionsRoot, id, fileName)

    /**
     * 关闭一个会话实例：先关全部会话级日志写流，再 flush + 关事件存储。
     * 所有销毁会话实例的路径（release / remove / 卸载）都走这里，保证写流不泄漏——
     * Windows 下日志句柄不释放会挡住 remove 的删目录。
     */
    async function closeSessionEntry(entry: InternalEntry): Promise<void> {
      // 日志服务调用期取（不 inject：避免日志插件停用级联停用本核心服务）；缺失时跳过。
      const logService = ctx.get<LogService>(LOG_SERVICE_NAME)
      if (logService !== undefined) {
        await Promise.all(SESSION_LOG_FILES.map((f) => logService.close(sessionLogPath(entry.session.id, f))))
      }
      await entry.session.close()
    }

    async function ensureLoaded(id: string): Promise<InternalEntry> {
      const existing = entries.get(id)
      if (existing !== undefined) {
        await existing.ready
        return existing
      }
      const store = jsonlStore({ root: sessionsRoot, id })
      const session = createSession(store, { sessionId: id, onEvent: emitSessionEvent })
      const ready = awaitSessionReady(session)
      const entry: InternalEntry = { session, ready, running: false }
      entries.set(id, entry)
      try {
        await ready
      } catch (error) {
        // 加载失败（例如锁冲突）不保留半就绪实例，避免后续调用拿到坏状态。
        entries.delete(id)
        throw error
      }
      return entry
    }

    /**
     * 释放空闲实例：close（内部先落盘）+ 移出缓存。
     * 运行中的会话与当前活跃会话不释放。
     */
    async function release(id: string): Promise<void> {
      const entry = entries.get(id)
      if (entry === undefined || entry.running || activeId === id) return
      entries.delete(id) // 是否应该下移一步
      await closeSessionEntry(entry)
    }

    /** 删除单个会话：关实例（含日志写流）再移除目录；不存在时幂等。 */
    async function removeOne(id: string): Promise<void> {
      const entry = entries.get(id)
      if (entry !== undefined) {
        // closeSessionEntry 先关 model.log 写流，确保后面 rm 整个会话目录不被句柄挡住。
        await closeSessionEntry(entry)
        entries.delete(id)
      }
      // Windows 上刚写完的文件可能短暂被占用（AV / 延迟释放），重试几次再放弃。
      await rm(join(sessionsRoot, id), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }

    /** 磁盘与缓存里已知的全部会话 id；新会话在前。 */
    async function listSessionIds(): Promise<string[]> {
      const seen = new Set(entries.keys())
      try {
        const names = await readdir(sessionsRoot)
        for (const name of names) {
          if (isValidSessionId(name)) seen.add(name)
        }
      } catch (error) {
        // 目录读取失败时降级为「仅缓存」，但要留痕，便于排查。
        console.warn('[session] 读取会话目录失败，回退到缓存：', error)
      }
      return [...seen].sort((a, b) => b.localeCompare(a))
    }

    const sessionManager: SessionManager = {
      sessionOf(id): Session {
        const entry = entries.get(id)
        if (entry === undefined) throw new Error(`会话管理器：会话「${id}」尚未加载`)
        return entry.session
      },

      list(): Promise<string[]> {
        return listSessionIds()
      },

      async summarize(id): Promise<SessionFacts> {
        assertSessionId(id)
        const meta = await readSessionMeta(sessionsRoot, id)
        if (meta === null) throw new Error(`会话「${id}」缺少有效的 meta.json`)
        const entry = entries.get(id)
        // 驻留实例的内存事件比文件更新（可能尚未 flush），优先使用。
        if (entry !== undefined) return factsFromEvents(id, entry.session.events(), meta)
        return readSessionFacts(sessionsRoot, id)
      },

      async readEvents(id): Promise<readonly SessionEvent[]> {
        assertSessionId(id)
        const entry = entries.get(id)
        if (entry !== undefined) return entry.session.events()
        return readLogEvents(sessionsRoot, id)
      },

      dirOf(id): string {
        assertSessionId(id)
        return join(sessionsRoot, id)
      },

      async create(agentId: string, projectId: string, opts?: { parentId?: string }): Promise<{ id: string; session: Session }> {
        const id = genSessionId()
        // agentId / projectId 是会话身份的一部分：先落 meta，再建实例，保证任何已存在的会话都能解析回去。
        await writeSessionMeta(sessionsRoot, id, {
          agentId,
          projectId,
          ...(opts?.parentId !== undefined ? { parentId: opts.parentId } : {}),
        })
        const store = jsonlStore({ root: sessionsRoot, id })
        const session = createSession(store, { sessionId: id, onEvent: emitSessionEvent })
        const ready = awaitSessionReady(session)
        const entry: InternalEntry = { session, ready, running: false }
        entries.set(id, entry)
        // 失败由后续 ensureLoaded 统一抛出；这里只避免未处理的 rejection。
        void ready.catch(() => {})
        return { id, session }
      },

      async currentAgentId(id): Promise<string> {
        assertSessionId(id)
        // 驻留实例的内存事件比文件新（移交可能尚未 flush），优先使用。
        const entry = entries.get(id)
        const events = entry !== undefined ? entry.session.events() : await readLogEvents(sessionsRoot, id)
        const lastHop = handoffChain(events).at(-1)
        if (lastHop !== undefined) return lastHop.to

        const meta = await readSessionMeta(sessionsRoot, id)
        const agentId = meta?.agentId
        if (typeof agentId !== 'string' || agentId === '') {
          throw new Error(`会话「${id}」缺少 agentId`)
        }
        return agentId
      },

      async getProjectId(id): Promise<string> {
        assertSessionId(id)
        const meta = await readSessionMeta(sessionsRoot, id)
        if (meta === null) throw new Error(`会话「${id}」缺少有效的 meta.json`)
        return meta.projectId
      },

      async getParentId(id): Promise<string | null> {
        assertSessionId(id)
        const meta = await readSessionMeta(sessionsRoot, id)
        if (meta === null) throw new Error(`会话「${id}」缺少有效的 meta.json`)
        return meta.parentId ?? null
      },

      async listProjectSessions(projectId): Promise<string[]> {
        const ids: string[] = []
        for (const id of await listSessionIds()) {
          const meta = await readSessionMeta(sessionsRoot, id)
          // meta 不可读（缺失或字段不合法）时无从判定归属，跳过：单条坏数据不应阻断批量操作。
          if (meta === null || meta.projectId !== projectId) continue
          ids.push(id)
        }
        return ids
      },

      async ensureScratchDir(id): Promise<string> {
        assertSessionId(id)
        const dir = join(sessionsRoot, id, SCRATCH_DIR_NAME)
        await mkdir(dir, { recursive: true })
        return dir
      },

      modelCallLogs(id): ModelCallLogs {
        // 调用期取日志服务（不 inject）：日志插件启用 / 停用热插拔时始终拿到当前实例；
        // 缺失时返回 no-op，模型调用照常进行，不回退到全局 app.log。
        const logService = ctx.get<LogService>(LOG_SERVICE_NAME)
        if (logService === undefined) return NOOP_LOGS
        return {
          http: logService.fileLogger(sessionLogPath(id, HTTP_LOG_FILE), 'http'),
          model: logService.fileLogger(sessionLogPath(id, MODEL_LOG_FILE), 'model'),
        }
      },

      async saveReasoning(session, turn, step, text): Promise<ReasoningMeta> {
        const dir = join(sessionsRoot, session.id, REASONING_DIR_NAME)
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, reasoningFileName(turn, step)), text, 'utf8')
        return { chars: text.length, preview: reasoningPreview(text) }
      },

      async readReasoning(id, seq): Promise<string | null> {
        assertSessionId(id)
        const entry = entries.get(id)
        // 驻留实例的内存事件比文件新；只读场景直接读日志，不创建实例、不持锁。
        const events = entry !== undefined ? entry.session.events() : await readLogEvents(sessionsRoot, id)
        const event = events.find((item) => item.seq === seq)
        if (event === undefined) return null
        // 规划请求同样会产出思考：plan/created 也带 step 与摘要，和 assistant/message 一样可读。
        if (event.type !== 'assistant/message' && event.type !== 'plan/created') return null
        if (event.reasoning === undefined) return null

        const path = join(sessionsRoot, id, REASONING_DIR_NAME, reasoningFileName(event.turn, event.step))
        try {
          return await readFile(path, 'utf8')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
          throw error
        }
      },

      async getTitle(id): Promise<string | null> {
        assertSessionId(id)
        const meta = await readSessionMeta(sessionsRoot, id)
        const title = meta?.title
        return typeof title === 'string' && title.trim() !== '' ? title : null
      },

      async rename(id, title): Promise<void> {
        assertSessionId(id)
        const meta = await readSessionMeta(sessionsRoot, id)
        if (meta === null) throw new Error(`会话「${id}」缺少 meta.json`)
        await writeSessionMeta(sessionsRoot, id, { ...meta, title })
      },

      async remove(id): Promise<void> {
        assertSessionId(id)
        // 级联删除 dispatch 产生的子会话：嵌套深度恒为 1，父会话空闲时子会话必已结束。
        for (const other of await listSessionIds()) {
          if (other === id) continue
          const meta = await readSessionMeta(sessionsRoot, other)
          if (meta?.parentId === id) await removeOne(other)
        }
        await removeOne(id)
        // 活跃会话被删后置空；下一次 POST /api/chat 会先 switchActive 到新会话。
        if (activeId === id) activeId = null
      },

      async switchActive(id): Promise<void> {
        assertSessionId(id)
        if (activeId === id) return
        await ensureLoaded(id)
        const previous = activeId
        activeId = id
        if (previous !== null) await release(previous)
      },

      async beginRun(id): Promise<boolean> {
        assertSessionId(id)
        const entry = await ensureLoaded(id)
        if (entry.running) return false
        entry.running = true
        return true
      },

      async finishRun(id): Promise<void> {
        const entry = entries.get(id)
        if (entry === undefined) return
        entry.running = false
        // 切走的会话在本轮结束后立刻回收；活跃会话保留。
        if (activeId !== id) await release(id)
      },

      isRunning(id): boolean {
        return entries.get(id)?.running ?? false
      },

      async hasReadFile(sessionId, workingDir, absolutePath) {
        const entry = entries.get(sessionId)
        if (entry === undefined) return false
        let events: readonly SessionEvent[]
        try {
          events = entry.session.events()
        } catch {
          // 活跃会话实例尚未就绪（理论上不会发生在工具执行期），按未读过处理。
          return false
        }
        const target = normalizePath(workingDir, absolutePath)
        const callIds = new Set<string>()
        for (const event of events) {
          if (event.type !== 'tool/call' || event.name !== 'read_file') continue
          const path = typeof event.args.path === 'string' ? event.args.path : ''
          if (path !== '' && normalizePath(workingDir, path) === target) callIds.add(event.callId)
        }
        if (callIds.size === 0) return false
        return events.some((event) => event.type === 'tool/result' && event.ok && callIds.has(event.callId))
      },
    }

    // 启动：只在显式指定 initialActiveId 时预加载；否则保持空态。
    // 会话由前端草稿态在首条消息发送时创建，避免启动即产生空会话。
    if (initialActiveId !== undefined) {
      await ensureLoaded(initialActiveId)
      activeId = initialActiveId
    }

    ctx.provide<SessionManager>(SESSION_MANAGER_SERVICE_NAME, sessionManager)

    // 卸载时：逐个关闭会话（closeSessionEntry 先关 model.log 写流，再落盘事件）
    ctx.effect(async () => {
      for (const [, entry] of entries) {
        try {
          await closeSessionEntry(entry)
        } catch (error) {
          // 关闭失败意味着可能丢最后一批事件，必须留痕，不能静默。
          console.error('[session] 关闭会话失败：', error)
        }
      }
    })
  },
}
