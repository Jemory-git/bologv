/**
 * HTTP 层业务错误定义。
 *
 * handler 里 throw 这些错误表示**业务错误**（参数错、找不到、冲突）；
 * 它们都是 Http200Error 的子类，「错误 → envelope」的翻译统一在 middleware/error.ts，
 * 这里只负责给出语义与错误码。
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
