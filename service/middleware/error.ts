/**
 * 顶层错误处理中间件：错误 → 响应 envelope 的唯一翻译点。
 *   - Http200Error 及其子类 → ctx.apiError → HTTP 200 + code:-1 + errCode
 *     （涵盖 HTTP 层业务错误、模型域、会话存储、编排循环等各域业务失败）
 *   - 其余未知异常          → HTTP 500 + { error } 直出（UI 公共错误通道）
 *
 * 只认一个基类：新增业务错误只需继承 Http200Error，不必回来加分支。
 */

import { Http200Error } from '@pkg/errors'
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

      // 其余都是没被预期的异常：HTTP 500 + 极简 body，交给 UI 的公共错误通道。
      ctx.status = 500
      ctx.body = { error: err instanceof Error ? err.message : String(err) }
    }
  }
}
