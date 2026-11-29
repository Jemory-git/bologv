/**
 * 模型域错误类型：语言/图片等任务域共用。
 *
 * 按两轴归属划分基类：
 *   - 业务错误继承 Http200Error（配置缺失、模型选择不当、请求与能力不匹配）——200 envelope，调用点就近处理。
 *   - 系统性错误继承 SystemError（上游响应不可解析、上游服务不可用）——真实 5xx，传输层统一处理。
 */

import { Http200Error, SystemError } from '@pkg/errors'

/** 配置类业务错误基类，携带 errCode 供边界映射。 */
export class ModelConfigError extends Http200Error {
  constructor(message: string, errCode: number) {
    super(message, errCode)
    this.name = 'ModelConfigError'
  }
}

/** 404 — 请求的模型无法解析（无厂商、modelId 不存在，或协议与任务不匹配）。 */
export class ModelNotFoundError extends ModelConfigError {
  constructor(message: string) {
    super(message, 404)
    this.name = 'ModelNotFoundError'
  }
}

/** 400 — 厂商的 apiKeyEnv 环境变量未设置。 */
export class ApiKeyMissingError extends ModelConfigError {
  constructor(message: string) {
    super(message, 400)
    this.name = 'ApiKeyMissingError'
  }
}

/** 400 — 请求内容与模型能力不匹配（如向纯文生图模型传参考图）。 */
export class ModelRequestError extends Http200Error {
  constructor(message: string) {
    super(message, 400)
    this.name = 'ModelRequestError'
  }
}

/** 502 — 上游模型响应形状不符或工具参数无法解析（系统性：上游返回的数据不可用）。 */
export class ModelResponseError extends SystemError {
  constructor(message: string) {
    super(message, 502)
    this.name = 'ModelResponseError'
  }
}

/**
 * 上游模型服务不可用（网关语义）：真实 HTTP 502。
 * errCode 记录上游原始失败码（HTTP 状态 / 504 超时 / 502 网络与解析失败），供程序化区分。
 */
export class UpstreamError extends SystemError {
  constructor(message: string, errCode: number) {
    super(message, 502, errCode)
    this.name = 'UpstreamError'
  }
}
