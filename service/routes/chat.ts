/**
 * 对话发起。
 *   POST /api/chat              → data: { ok: true }
 *   POST /api/chat/:id/abort    → data: { ok: true }（请求取消本轮；未在运行则 409）
 *
 * body 必须带 sessionId：路由层先 manager.switchActive(sessionId) 加载实例，
 * 再把 sessionId 显式交给 orchestrator——编排服务按事件日志解析当前 agent、选循环，
 * 并在移交后接力开下一轮；后台继续跑时不受用户后续切换会话影响。
 * per-session 单飞锁防止同一会话并发运行交错写日志。
 *
 * 参考文件只传路径：元信息与内容由服务端读取，发送前先校验模型能力，
 * 避免带着发不出去的消息进入运行态。
 *
 * 主模型不由请求指定：和服务端其余能力一样读取「模型偏好」中的语言默认模型，
 * UI 的选择之所以立即持久化，正是为了成为这里的唯一事实来源。
 * 请求级 modelRef 仅保留给内部调用（如 understand_image 指定读图模型）。
 *
 * 响应只表示本轮完成；本轮事件经 IPC broadcast 推送给渲染进程，
 * 历史事件经 GET /api/sessions/:id/events 拉取。
 */

import Router from '@koa/router'
import { join } from 'node:path'
import { ModelNotFoundError } from '@pkg/models'
import { isValidSessionId } from '@pkg/session'
import type { Booted } from '../context.ts'
import { ConflictError, ValidationError } from '../errors.ts'
import { resolveDefaultModelRef } from '../storage/index.ts'
import { assertReferencesUsable } from '../references/validate.ts'
import { snapshotImageReferences } from '../references/snapshot.ts'
import { MAX_REFERENCE_PATHS } from '../references/files.ts'
import type { ChatRequest } from '../../shared/contracts/dto.ts'

export function createChatRouter(bootedPromise: Promise<Booted>) {
  const router = new Router()

  router.post('/', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const body = (ctx.request.body ?? {}) as Partial<ChatRequest>

    const text = typeof body.text === 'string' ? body.text.trim() : ''
    const referencePaths = readReferencePaths(body.referencePaths)
    if (referencePaths.length > MAX_REFERENCE_PATHS) {
      throw new ValidationError(`一次最多添加 ${MAX_REFERENCE_PATHS} 个参考文件`)
    }
    if (text === '' && referencePaths.length === 0) {
      throw new ValidationError('消息文本与参考文件至少需要一项')
    }

    const modelRef = await resolveDefaultModelRef('language')
    if (modelRef === undefined) {
      throw new ModelNotFoundError('没有可用的语言模型，请先在「配置模型」中添加并在「模型偏好」中选择')
    }
    const sessionId = String(body.sessionId ?? '').trim()
    if (!isValidSessionId(sessionId)) throw new ValidationError('无效的会话标识')

    // 会话可能已被移交：当前 agent 由事件日志决定，这里只校验它仍已注册。
    const agentId = await booted.sessionManager.currentAgentId(sessionId)
    if (booted.agents.get(agentId) === undefined) {
      throw new ValidationError(`会话绑定的 agent 未注册：${agentId}`)
    }

    if (booted.sessionManager.isRunning(sessionId)) {
      throw new ConflictError('当前会话已有任务在运行中')
    }

    // 先校验参考文件存在且类型可处理，再占用运行态。
    const references = await assertReferencesUsable(referencePaths, modelRef)
    // 图片快照进会话目录（回填 snapshotPath），多模态直传从快照读，避免原文件变更漂移。
    const referencesWithSnapshots = await snapshotImageReferences(references, join(booted.sessionsRoot, sessionId))

    // 切换到目标会话：加载实例并释放上一个空闲实例
    await booted.sessionManager.switchActive(sessionId)

    // beginRun 内部会再次校验运行态（避免检查与占用之间的竞态）
    const started = await booted.sessionManager.beginRun(sessionId)
    if (!started) {
      throw new ConflictError('当前会话已有任务在运行中')
    }

    try {
      await booted.orchestrator.run({
        sessionId,
        modelRef,
        input: { kind: 'user', text, references: referencesWithSnapshots },
      })
      ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
    } finally {
      await booted.sessionManager.finishRun(sessionId)
    }
  })

  // POST /:sessionId/abort — 请求取消本轮：只触发信号，循环在安全点收尾并记 run/aborted。
  // 不在此处清状态：pending 由 idle 快照解除，HTTP 返回只表示「取消请求已受理」。
  router.post('/:sessionId/abort', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const sessionId = String(ctx.params.sessionId ?? '').trim()
    if (!isValidSessionId(sessionId)) throw new ValidationError('无效的会话标识')
    if (!booted.runs.abort(sessionId)) throw new ConflictError('当前会话没有在运行的任务')
    ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
  })

  return router
}

/** 只接受非空字符串路径；去重并保持顺序。 */
function readReferencePaths(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new ValidationError('referencePaths 必须是数组')

  const paths: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ValidationError('referencePaths 只能包含非空字符串')
    }
    paths.push(item.trim())
  }
  return [...new Set(paths)]
}
