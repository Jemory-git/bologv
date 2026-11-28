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
