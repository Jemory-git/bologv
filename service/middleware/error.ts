/**
 * 顶层错误处理中间件：错误 → 响应的唯一翻译点。
 *   - Http200Error 及其子类 → ctx.apiError → HTTP 200 + code:-1 + errCode
 *     （请求已处理、结果为业务否定，调用点就近处理）
 *   - SystemError 及其子类 → 真实 HTTP 5xx + 可读 msg
 *     （外部依赖/运行环境失败，由 UI 传输层单点统一处理）
 *   - 其余未知异常          → HTTP 500 + { error } 直出（UI 公共错误通道）
 *
 * 只认两个基类：新增错误只需继承其一，不必回来加分支。
 */

import { Http200Error, SystemError } from '@pkg/errors'
import type { Next } from 'koa'

export function errorMiddleware() {
  return async (ctx: KoaContext, next: Next) => {
    try {
      await next()
    } catch (err) {
      // 业务错误：请求处理完了，只是结果否定 —— 用 200 带回可读消息与 errCode。
      if (err instanceof Http200Error) {
        ctx.apiError({ msg: err.message, errCode: err.errCode })
        return
      }

      // 系统性错误：外部依赖不可用等 —— 真实 5xx + 可读消息，供 UI 传输层统一处理。
      if (err instanceof SystemError) {
        ctx.status = err.httpStatus
        ctx.body = { code: -1, errCode: err.errCode, msg: err.message }
        return
      }

      // 其余都是没被预期的异常：HTTP 500 + 极简 body，交给 UI 的公共错误通道。
      ctx.status = 500
      ctx.body = { error: err instanceof Error ? err.message : String(err) }
    }
  }
}
