/**
 * 对话发起与预算恢复。
 *   POST /api/chat                    → data: { ok: true, status: 'done' | 'paused' }
 *   POST /api/chat/:id/resume         → data: { ok: true, status: 'done' | 'paused' }
 *   POST /api/chat/:id/abort          → data: { ok: true }
 *
 * resume 使用独立 AgentInput，不写伪造的 user/message。暂停前的当前工具批次已经真实执行并落盘，
 * 恢复后的第一次模型请求直接从同一份事件历史消费这些结果。per-session 单飞锁防止并发写日志。
 */

import Router from '@koa/router'
import { join } from 'node:path'
import { ModelNotFoundError } from '@pkg/models'
import { isValidSessionId } from '@pkg/session'
import type { AgentInput } from '@pkg/loop'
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

    const modelRef = await requireLanguageModel()
    const sessionId = String(body.sessionId ?? '').trim()
    if (!isValidSessionId(sessionId)) throw new ValidationError('无效的会话标识')

    // 先校验参考文件存在且类型可处理，再占用运行态；图片快照保证历史引用字节不漂移。
    const references = await assertReferencesUsable(referencePaths, modelRef)
    const referencesWithSnapshots = await snapshotImageReferences(references, join(booted.sessionsRoot, sessionId))
    const outcome = await executeChatRun(booted, sessionId, modelRef, {
      kind: 'user',
      text,
      references: referencesWithSnapshots,
    })
    ctx.apiSuccess({ msg: 'ok', data: { ok: true, status: outcome.kind } })
  })

  // POST /:sessionId/resume — 只恢复最近明确处于 run/paused 的会话，不附加用户文本。
  router.post('/:sessionId/resume', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const sessionId = String(ctx.params.sessionId ?? '').trim()
    if (!isValidSessionId(sessionId)) throw new ValidationError('无效的会话标识')
    const modelRef = await requireLanguageModel()
    const outcome = await executeChatRun(booted, sessionId, modelRef, { kind: 'resume' })
    ctx.apiSuccess({ msg: 'ok', data: { ok: true, status: outcome.kind } })
  })

  // POST /:sessionId/abort — 请求取消本轮：只触发信号，循环在安全点收尾并记 run/aborted。
  router.post('/:sessionId/abort', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const sessionId = String(ctx.params.sessionId ?? '').trim()
    if (!isValidSessionId(sessionId)) throw new ValidationError('无效的会话标识')
    if (!booted.runs.abort(sessionId)) throw new ConflictError('当前会话没有在运行的任务')
    ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
  })

  return router
}

async function executeChatRun(
  booted: Booted,
  sessionId: string,
  modelRef: string,
  input: AgentInput,
) {
  const agentId = await booted.sessionManager.currentAgentId(sessionId)
  if (booted.agents.get(agentId) === undefined) {
    throw new ValidationError(`会话绑定的 agent 未注册：${agentId}`)
  }
  if (input.kind === 'resume') {
    const events = await booted.sessionManager.readEvents(sessionId)
    if (events.at(-1)?.type !== 'run/paused') throw new ConflictError('当前会话没有可恢复的暂停任务')
  }
  if (booted.sessionManager.isRunning(sessionId)) {
    throw new ConflictError('当前会话已有任务在运行中')
  }

  await booted.sessionManager.switchActive(sessionId)
  const started = await booted.sessionManager.beginRun(sessionId)
  if (!started) throw new ConflictError('当前会话已有任务在运行中')
  try {
    return await booted.orchestrator.run({ sessionId, modelRef, input })
  } finally {
    await booted.sessionManager.finishRun(sessionId)
  }
}

async function requireLanguageModel(): Promise<string> {
  const modelRef = await resolveDefaultModelRef('language')
  if (modelRef === undefined) {
    throw new ModelNotFoundError('没有可用的语言模型，请先在「配置模型」中添加并在「模型偏好」中选择')
  }
  return modelRef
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
