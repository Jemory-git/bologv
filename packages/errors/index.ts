/**
 * 业务错误的公共契约：一个类 + 一个约定。
 *
 * 「业务错误」= 请求本身处理完了，只是结果是否定：参数不合、资源不存在、上游拒绝、
 * 本轮步数用尽……这类失败必须让 UI 拿到可读消息与 errCode，
 * 而不是被当成意外异常丢进 500 公共通道。
 *
 * 放置层级的取舍：package 是各域共用的基础层，models / session / loop 都能依赖；
 * 而 shared 是 UI↔service 的协议层，域包反向依赖它会把 Koa 之类的服务端细节拖进域逻辑。
 */

/** 需要以 HTTP 200 + 错误 envelope 返回的业务错误基类。 */
export class Http200Error extends Error {
  /** 业务错误码，随 envelope 返回给 UI；与 HTTP 状态码无关。 */
  readonly errCode: number

  constructor(message: string, errCode: number) {
    super(message)
    this.name = 'Http200Error'
    this.errCode = errCode
  }
}

/**
 * 系统性错误基类：与具体业务逻辑无关的失败（上游依赖不可用、超时、网络中断等）。
 *
 * 与 Http200Error 的两轴分工：
 *   - Http200Error：请求被处理了，结果是业务否定 → HTTP 200 + envelope，调用点就近处理。
 *   - SystemError：不是请求本身的问题，而是外部依赖/运行环境失败 → 真实 HTTP 5xx，
 *     由传输层（ui/http/fetch.ts）作为单一拦截点统一处理。
 *
 * 携带真实 httpStatus（502/503/504）与面向用户的可读 message；errCode 供程序化区分具体原因。
 */
export class SystemError extends Error {
  /** 对客户端呈现的 HTTP 状态码。 */
  readonly httpStatus: number
  /** 细粒度错误码（如上游原始状态），随 body 返回供程序化判断。 */
  readonly errCode: number

  constructor(message: string, httpStatus = 502, errCode = httpStatus) {
    super(message)
    this.name = 'SystemError'
    this.httpStatus = httpStatus
    this.errCode = errCode
  }
}

/**
 * 取任意异常的可读消息：Error 取 .message（剥掉类名前缀），其余兜底 String()。
 *
 * 全仓大量 `error instanceof Error ? error.message : String(error)` 的统一归宿。
 * 为什么不放各域包：这是跨域通用的纯函数，models / session / tools / loop / ui 都要用，
 * 放在基础层避免每个包各写一份。
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
