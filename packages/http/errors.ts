/**
 * HTTP 传输层错误：与协议/业务无关，只描述「请求没拿到可用响应」。
 *
 * 刻意继承原生 Error 而非 Http200Error / SystemError —— http 包必须保持
 * 协议/域无关；由上层（models 等域）负责把它们翻译成可读的业务/系统性错误。
 */

/** 上游返回非 2xx：保留状态码与原始响应体，供上层翻译成可读错误。 */
export class HttpError extends Error {
  readonly status: number
  readonly body: string

  constructor(status: number, body: string, message?: string) {
    super(message ?? `HTTP ${status}`)
    this.status = status
    this.body = body
    this.name = 'HttpError'
  }
}

/** 请求超时（AbortController 触发）。 */
export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`request timed out after ${ms}ms`)
    this.name = 'TimeoutError'
  }
}
