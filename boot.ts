/**
 * 插件树装配：createRoot + 按插件清单逐个 use。
 *
 * 对外暴露 Booted 结构，供 Koa server 和生命周期层消费。
 */

import { isAbsolute, resolve } from 'node:path'
import { app } from 'electron'
import { createRoot, type Context, type CordisEvents } from '@pkg/cordis'
import { SESSION_MANAGER_SERVICE_NAME, type SessionEvent, type SessionEvents, type SessionManager } from '@pkg/session'
import { AGENT_LOOP_SERVICE_NAME, type AgentLoopService } from '@pkg/loop'
import { LOG_SERVICE_NAME, type LogService } from '@pkg/log'
import { pluginManifest, builtinSkills } from '@pkg/agent-assistant'
import { createSkillsManager, SKILLS_CATALOG_SERVICE_NAME, type SkillCatalogService } from '@pkg/skills'
import { loadModelPreferences, loadModels, loadToolSettings, resolveWorkingDir } from './service/storage/index.ts'
import { readUserSkills } from './service/storage/skills.ts'
import { APP_PATHS } from './service/paths.ts'
import { resolveImageEmbeds } from './service/references/image-embed.ts'
import { inspectReferencePath, readReferenceBytes, readReferenceText } from './service/references/files.ts'
import type { ReferenceReaderApi, SystemInfo } from '@pkg/tools'

/** 主进程事件契约：内核事件 + 会话域事件。createRoot 与 Booted.root 共用，监听方免强转。 */
export type AppEvents = CordisEvents & SessionEvents

export interface Booted {
  root: Context<AppEvents>
  sessionManager: SessionManager
  loop: AgentLoopService
  plugins: string[]
  /** 会话根目录；每个会话一个子目录。 */
  sessionsRoot: string
  /** 文件类工具的沙箱根目录；启动时确定，IPC 与工具共用这一份。 */
  workingDir: string
}

let booting: Promise<Booted> | undefined

/** 启动插件树；会话和设置落在用户数据目录，安装目录保持只读。 */
async function doBoot(): Promise<Booted> {
  const root = createRoot<AppEvents>()
  const plugins: string[] = []

  // 启动探针 → 日志：wait 在 use() 内同步发射，此刻 log 插件必然尚未就位，
  // 直接 ctx.get 会丢掉全部 boot 期事件；挂到 logReady 上，就绪后按注册顺序补写。
  // log 缺失或超时时静默丢弃，不阻断启动（与其他插件按需取 log 的策略一致）。
  const logReady = root
    .wait([LOG_SERVICE_NAME])
    .then(() => root.get<LogService>(LOG_SERVICE_NAME)?.logger('boot'))
    .catch(() => undefined)
  root.on('plugin/wait', ({ name, inject }) => {
    void logReady.then((log) => log?.info('插件等待依赖', { plugin: name, inject }))
  })
  root.on('plugin/start', (name) => {
    void logReady.then((log) => log?.info('插件开始装配', { plugin: name }))
  })
  // ready 与 start 配对：有 start 无 ready = 卡在 apply()；同时收集就绪清单供 boot 信息使用。
  root.on('plugin/ready', (name) => {
    plugins.push(name)
    void logReady.then((log) => log?.info('插件就绪', { plugin: name }))
  })
  // 落盘探针：每个 tool-outcome 都会触发，频率高，故用 debug——默认 info 阈值下不输出，
  // 排查「事件是否真落盘、按什么安全点落盘」时在 log 插件配置里开 level: 'debug'。
  root.on('checkpoint/flushed', (reason) => {
    void logReady.then((log) => log?.debug('会话事件已落盘', { reason }))
  })

  const workingDir = await resolveWorkingDir()
  const sessionsRoot = APP_PATHS.sessionsDir

  // 技能目录：内置（bundle）+ 外置（用户目录）合并成一份运行时目录。
  // prompt、load_skill、HTTP 三处消费方共用它；写入外置技能后由 HTTP 层触发 reload。
  const skillsManager = createSkillsManager({ builtin: builtinSkills, loadUser: readUserSkills })
  await skillsManager.reload()
  root.provide<SkillCatalogService>(SKILLS_CATALOG_SERVICE_NAME, skillsManager)

  // 并发读取持久化配置（boot 时读一次；models 例外——provider 按请求时点读取）
  const toolSettings = await loadToolSettings()

  // 参考文件读取能力：复用 references 规则读任意绝对路径，注入给 read_file/understand_image 工具。
  const referenceReader: ReferenceReaderApi = {
    inspect: (path) => inspectReferencePath(path),
    readText: async (path) => readReferenceText(await inspectReferencePath(path)),
    readImage2B64: async (path) => {
      const reference = await inspectReferencePath(path)
      const data = await readReferenceBytes(reference)
      return data === null ? null : { mime: reference.mime, data: data.toString('base64') }
    },
  }

  // 覆盖写保护：从活跃会话的事件日志判断「本会话是否已成功读过该文件」。
  // 工具是单例、不持有会话状态，因此这份查询由组合根注入。
  const hasReadFile = async (absolutePath: string): Promise<boolean> => {
    const sessionManager = root.get<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
    if (sessionManager === undefined) return false

    let events: readonly SessionEvent[]
    try {
      events = sessionManager.active.events()
    } catch {
      // 没有活跃会话（理论上不会发生在工具执行期），按未读过处理。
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
  }

  // 应用自身信息：只读快照，供 get_system_info 工具回答「装在哪、配置在哪」。
  const systemInfo: SystemInfo = {
    appVersion: app.getVersion(),
    installDir: APP_PATHS.installDir,
    settingsDir: APP_PATHS.settingsDir,
    sessionsDir: sessionsRoot,
    workingDir,
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron ?? '',
    nodeVersion: process.versions.node,
  }

  // 并发启动：每个插件自行 wait(inject)，顺序与加载结果无关。
  await Promise.all(
    pluginManifest({
      sessionsRoot,
      logsDir: APP_PATHS.logsDir,
      workingDir,
      getVendors: loadModels,
      getModelPreferences: loadModelPreferences,
      resolveImageEmbeds,
      toolSettings,
      referenceReader,
      hasReadFile,
      systemInfo,
      skills: skillsManager,
    }).map((plugin) => root.use(plugin.plugin, plugin.config)),
  )

  const sessionManager = root.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
  const loop = root.require<AgentLoopService>(AGENT_LOOP_SERVICE_NAME)
  return {
    root,
    sessionManager,
    loop,
    plugins,
    workingDir,
    sessionsRoot,
  }
}

/** 路径归一：相对路径按工作目录展开；Windows 文件系统忽略大小写，比较时一并小写。 */
function normalizePath(workingDir: string, input: string): string {
  const absolute = isAbsolute(input) ? resolve(input) : resolve(workingDir, input)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

/** 同一个插件树只启动一次；窗口重建时复用。 */
export function ensureBooted(): Promise<Booted> {
  booting ??= doBoot()
  return booting
}

/** teardown 时消费：await root.close() 确保所有会话 flush 落盘后再退出进程。 */
export async function teardown(): Promise<void> {
  const booted = await booting?.catch(() => undefined)
  if (booted === undefined) return
  await booted.root.close()
}
