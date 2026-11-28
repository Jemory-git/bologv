/**
 * 模型域错误：provider 可信号的业务失败（配置类 / 响应类），语言/图片等任务域共用。
 *
 * 继承 Http200Error —— 定义方不依赖 service，但语义上是「业务失败」，
 * 边界（errorMiddleware）据此统一翻译成 apiError envelope；
 * 其余未知异常仍走 HTTP 500 → UI 公共错误通道。
 */

import { Http200Error } from '@pkg/errors'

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

/** 502 — 上游模型响应形状不符或工具参数无法解析。 */
export class ModelResponseError extends Http200Error {
  constructor(message: string) {
    super(message, 502)
    this.name = 'ModelResponseError'
  }
}
