/**
 * HTTP 响应契约的全局类型
 *
 * ResponseBody 是全局类型，
 * service 的 api-response 与 ui 的 fetch 共同消费。
 *
 */

declare global {
  interface ResponseBody<T = unknown, O = unknown> {
    code: number
    errCode?: number
    errMsg?: string
    other?: O
    msg: string
    data?: T
  }
}

export {}
