/**
 * 会话管理路由：列出 / 创建 / 读取历史 / 重命名。
 *
 *   GET    /api/sessions            → data: SessionSummary[]（按最近活跃倒序）
 *   POST   /api/sessions            → data: { id }（新建空会话，返回 id）
 *   GET    /api/sessions/:id/events → data: { agentId, events, running, runStatus? }
 *   GET    /api/sessions/:id/reasoning?seq=N → data: { text }（思考全文，按事件 seq 定位）
 *   PATCH  /api/sessions/:id        → data: { id, title }（重命名，写 meta.json）
 *   DELETE /api/sessions/:id        → data: { id }（删除目录；运行中的会话拒绝删除）
 *
 * 事件传输两条路径：历史走 HTTP，增量走 IPC broadcast（broadcast 载荷自带 sessionId）。
 */

import Router from '@koa/router'
import { DEFAULT_PROJECT_ID } from '@pkg/projects'
import { isValidSessionId } from '@pkg/session'
import { ValidationError } from '../errors.ts'

import type { Booted } from '../context.ts'
import type { SessionCreateRequest, SessionRenameRequest, SessionSummary } from '../../shared/contracts/dto.ts'
import type { SessionFacts, SessionManager } from '@pkg/session'

/** 标题长度上限（字符）。 */
const TITLE_MAX = 100

export function createSessionsRouter(bootedPromise: Promise<Booted>) {
  const router = new Router()

  // GET / — 只读摘要：不创建会话实例、不持写者锁。
  router.get('/', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const ids = await booted.sessionManager.list()
    // 单个会话 meta 损坏（无法归属项目）不应拖垮整个列表：跳过它，其余照常展示。
    const results = await Promise.allSettled(ids.map((id) => booted.sessionManager.summarize(id)))
    const summaries = results
      .filter((r): r is PromiseFulfilledResult<SessionFacts> => r.status === 'fulfilled')
      // dispatch 产生的子会话不进列表：只经父会话的工具卡下钻读取。
      .filter((r) => r.value.parentId === null)
      .map((r) => toSummary(r.value, booted.sessionManager))
    // 最近活跃优先；无事件的会话（lastActive=0）按 id（≈ 创建时间）倒序垫底。
    summaries.sort((a, b) => b.lastActive - a.lastActive || b.id.localeCompare(a.id))
    ctx.apiSuccess({ msg: 'ok', data: summaries })
  })

  // POST / — 创建新空会话，绑定 agent 与项目（均省略时用默认 agent + 默认项目）。
  router.post('/', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const body = (ctx.request.body ?? {}) as Partial<SessionCreateRequest>
    const requested = typeof body.agentId === 'string' ? body.agentId.trim() : ''
    const agent = requested === '' ? booted.agents.default() : booted.agents.get(requested)
    // 只有对话 agent 能开会话；executor 只能被 dispatch_agent 委托。
    if (agent === undefined || agent.definition.role !== 'conversation') {
      throw new ValidationError(`该 agent 不能发起对话：${requested}`)
    }

    const requestedProject = typeof body.projectId === 'string' ? body.projectId.trim() : ''
    let projectId = DEFAULT_PROJECT_ID
    if (requestedProject !== '') {
      const project = await booted.projects.get(requestedProject)
      if (project === null) throw new ValidationError(`未知的项目：${requestedProject}`)
      projectId = project.id
    }

    const created = await booted.sessionManager.create(agent.definition.id, projectId)
    ctx.apiSuccess({ msg: 'ok', data: { id: created.id, agentId: agent.definition.id, projectId } })
  })

  // GET /:id/events — 读取指定会话的完整事件历史（驻留实例优先，其次只读文件）。
  router.get('/:id/events', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const id = requireId(ctx.params.id)
    const [agentId, parentId, events] = await Promise.all([
      booted.sessionManager.getAgentId(id),
      booted.sessionManager.getParentId(id),
      booted.sessionManager.readEvents(id),
    ])
    // 运行态随历史一起返回：刷新/切换后 UI 据此恢复 pending 与「正在下载」等状态文案。
    const runStatus = booted.runs.current(id)
    ctx.apiSuccess({
      msg: 'ok',
      data: {
        agentId,
        parentId,
        events: [...events],
        running: booted.runs.isRunning(id),
        ...(runStatus !== undefined ? { runStatus } : {}),
      },
    })
  })

  // GET /:id/reasoning?seq=N — 按事件 seq 读取思考全文；路径由服务端从事件推导，不接受任意路径。
  router.get('/:id/reasoning', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const id = requireId(ctx.params.id)
    const seq = Number.parseInt(String(ctx.query.seq ?? ''), 10)
    if (!Number.isInteger(seq) || seq <= 0) throw new ValidationError('无效的事件序号')

    const text = await booted.sessionManager.readReasoning(id, seq)
    if (text === null) {
      ctx.apiError({ msg: '思考记录不存在', errCode: 404 })
      return
    }
    ctx.apiSuccess({ msg: 'ok', data: { text } })
  })

  // PATCH /:id — 重命名：只写 meta.json，不动事件日志。
  router.patch('/:id', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const id = requireId(ctx.params.id)
    const body = ctx.request.body as Partial<SessionRenameRequest> | undefined
    const title = typeof body?.title === 'string' ? body.title.trim() : ''

    if (title === '') {
      ctx.apiError({ msg: '标题不能为空', errCode: 400 })
      return
    }
    if (title.length > TITLE_MAX) {
      ctx.apiError({ msg: `标题不能超过 ${TITLE_MAX} 个字符`, errCode: 400 })
      return
    }

    await booted.sessionManager.rename(id, title)
    ctx.apiSuccess({ msg: 'ok', data: { id, title } })
  })

  // DELETE /:id — 删除会话：运行中拒绝，随后 flush / close / 移除目录。
  router.delete('/:id', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const id = requireId(ctx.params.id)

    if (booted.sessionManager.isRunning(id)) {
      ctx.apiError({ msg: '会话正在运行，暂时无法删除', errCode: 409 })
      return
    }

    await booted.sessionManager.remove(id)
    ctx.apiSuccess({ msg: 'ok', data: { id } })
  })

  return router
}

// —— helpers ——

/** 信任边界：路由参数 / 请求体里的 sessionId 必须格式合法，杜绝路径穿越。 */
function requireId(raw: unknown): string {
  const id = String(raw ?? '').trim()
  if (!isValidSessionId(id)) throw new ValidationError('无效的会话标识')
  return id
}

function toSummary(facts: SessionFacts, sessionManager: SessionManager): SessionSummary {
  const firstText = facts.firstUserText?.trim() ?? ''
  const fallbackTitle = firstText === ''
    ? `会话 ${facts.id.slice(-6)}`
    : truncate(firstText, 40)
  return {
    id: facts.id,
    agentId: facts.agentId,
    projectId: facts.projectId,
    title: facts.title ?? fallbackTitle,
    lastActive: facts.lastActive,
    preview: truncate(facts.lastPreview, 80),
    dir: sessionManager.dirOf(facts.id),
  }
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '…' : text
}
