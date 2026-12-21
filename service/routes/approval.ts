/**
 * 审批裁决与挂起查询。
 *   GET  /api/approval/pending?sessionId=  → data: ApprovalPendingResponse
 *   POST /api/approval/:requestId/decide   → data: ApprovalDecideResponse
 *
 * 审批请求经会话事件（approval/requested）推到 UI；裁决走这里的 HTTP POST。
 * 请求不存在或已结算返回 409：刷新后重放的旧卡片据此提示已失效，不静默成功。
 */

import Router from '@koa/router'
import { ConflictError, ValidationError } from '../errors.ts'
import type { Booted } from '../context.ts'
import type { ApprovalDecideRequest } from '../../shared/contracts/dto.ts'

export function createApprovalRouter(bootedPromise: Promise<Booted>): Router {
  const router = new Router()

  router.get('/pending', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const sessionId = typeof ctx.query.sessionId === 'string' && ctx.query.sessionId !== '' ? ctx.query.sessionId : undefined
    ctx.apiSuccess({ msg: 'ok', data: { requests: booted.approval.pending(sessionId) } })
  })

  router.post('/:requestId/decide', async (ctx: KoaContext) => {
    const booted = await bootedPromise
    const requestId = String(ctx.params.requestId ?? '')
    if (requestId === '') throw new ValidationError('requestId is required')
    const body = (ctx.request.body ?? {}) as ApprovalDecideRequest
    if (body.decision !== 'allow' && body.decision !== 'deny') {
      throw new ValidationError('decision must be allow or deny')
    }
    if (body.scope !== 'once' && body.scope !== 'session') {
      throw new ValidationError('scope must be once or session')
    }
    if (!booted.approval.decide(requestId, body.decision, body.scope)) {
      throw new ConflictError('审批请求不存在或已结算')
    }
    ctx.apiSuccess({ msg: 'ok', data: { ok: true } })
  })

  return router
}