/**
 * 上游传输失败的域内翻译。
 *
 * packages/http 只抛协议无关的传输异常（HttpError / TimeoutError）与原生 fetch 异常；
 * 它们不是 Http200Error，直接冒泡会被边界中间件当成未知异常 → 裸 500 + 英文原文。
 * 这里把「上游不可用」统一翻译成模型域业务错误（ModelResponseError, 502），
 * 让 UI 拿到可读的中文消息；其余非传输异常原样返回，交回上层按原语义处理。
 *
 * 翻译点放在 models 域而非 http 包：http 必须保持协议/域无关，且本项目为
 * models → http 单向依赖，反向翻译会把 models 拖进 http 造成循环依赖。
 */

import { HttpError, TimeoutError } from '@pkg/http'
import { ModelResponseError, UpstreamError } from './types.ts'

/** 上游错误体预览上限：够看清服务端的真实拒绝原因，又不至于把整段 HTML 塞进提示。 */
const MAX_DETAIL_CHARS = 300

/**
 * 把传输层异常翻译成模型域的系统性错误（SystemError 子类 → 真实 5xx）；
 * 无法识别的异常原样返回（由上层决定语义）。
 */
export function translateTransportError(error: unknown): unknown {
  if (error instanceof HttpError) {
    return new UpstreamError(describeHttpError(error), error.status)
  }
  if (error instanceof TimeoutError) {
    return new UpstreamError('请求上游模型超时，请检查网络后重试', 504)
  }
  if (error instanceof SyntaxError) {
    return new ModelResponseError('上游响应不是合法 JSON，无法解析')
  }
  if (error instanceof TypeError) {
    return new UpstreamError(`无法连接上游模型服务（${error.message}）`, 502)
  }
  return error
}

/** 供 Promise.catch 直接使用：翻译后重新抛出（返回 never 保持类型收窄）。 */
export function throwTranslated(error: unknown): never {
  throw translateTransportError(error)
}

/** 上游 HTTP 失败 → 状态语义 + 一段错误体预览。 */
function describeHttpError(error: HttpError): string {
  const reason = describeStatus(error.status)
  const detail = preview(error.body)
  return detail === '' ? reason : `${reason}：${detail}`
}

/** 上游 HTTP 状态 → 面向用户的中文说明。 */
function describeStatus(status: number): string {
  if (status === 401 || status === 403) return `密钥无效或无权访问（HTTP ${status}）`
  if (status === 404) return `接口地址不存在，请检查模型配置的路径（HTTP ${status}）`
  if (status === 429) return `请求过于频繁或额度已用尽（HTTP ${status}）`
  if (status >= 500) return `上游服务异常（HTTP ${status}）`
  if (status >= 400) return `上游拒绝了请求（HTTP ${status}）`
  return `上游返回异常状态（HTTP ${status}）`
}

/** 折叠空白并截断错误体，保留可诊断的真实原因。 */
function preview(body: string): string {
  const compact = body.replace(/\s+/g, ' ').trim()
  return compact.length > MAX_DETAIL_CHARS ? `${compact.slice(0, MAX_DETAIL_CHARS)}…` : compact
}
