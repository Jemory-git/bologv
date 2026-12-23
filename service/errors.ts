/**
 * service 层通用的业务错误语义：参数非法 / 资源不存在 / 状态冲突。
 *
 * 定位是「结果否定」而不是「传输失败」：错误类只表达语义，errCode 随 envelope 回给 UI；
 * 到 HTTP 的翻译只发生在 middleware/error.ts，路由与领域模块都不自己写 errCode。
 *
 * 因此路由之外也可以用：references/ 之类的领域模块抛出同一套错误，
 * 由顶层中间件统一翻译，避免同一种失败在路由里手写、在领域里抛异常两套写法。
 */

import { Http200Error } from '@pkg/errors'

/** 400 — 参数缺失、类型不符。 */
export class ValidationError extends Http200Error {
  constructor(message: string) {
    super(message, 400)
    this.name = 'ValidationError'
  }
}

/** 404 — 请求的资源不存在。 */
export class NotFoundError extends Http200Error {
  constructor(message: string) {
    super(message, 404)
    this.name = 'NotFoundError'
  }
}

/** 409 — 资源状态冲突（如 session 已在运行中）。 */
export class ConflictError extends Http200Error {
  constructor(message: string) {
    super(message, 409)
    this.name = 'ConflictError'
  }
}
