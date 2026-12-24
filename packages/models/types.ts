/**
 * 模型配置契约：settings/models.json 的共享形状。
 * 组合根、settings 存储、HTTP DTO、UI 配置面板都消费这份定义。
 *
 * 聊天能力的 Service Definition 在 language/types.ts（按任务子目录拆分）。
 */

// —— 协议（按任务作用域）——

/** 语言任务的参数协议阵营；决定聊天请求/响应如何翻译（language/protocols/）。 */
export const LANG_PROTOCOLS = ['openai-chat', 'openai-responses', 'anthropic'] as const
export type LangProtocol = (typeof LANG_PROTOCOLS)[number]

export function isLangProtocol(value: unknown): value is LangProtocol {
  return typeof value === 'string' && LANG_PROTOCOLS.includes(value as LangProtocol)
}

/**
 * 图片生成任务的参数协议阵营（image/protocols/）。
 * 每个值是一套完整调用方言，含调用模式（同步单发 / 异步提交+轮询）——
 * 模式不同意味着端点、请求头、响应解码都不同，故并入协议而非独立字段。
 */
export const IMG_PROTOCOLS = ['openai-img-sync', 'dashscope-img-async'] as const
export type ImgProtocol = (typeof IMG_PROTOCOLS)[number]

export function isImgProtocol(value: unknown): value is ImgProtocol {
  return typeof value === 'string' && IMG_PROTOCOLS.includes(value as ImgProtocol)
}

/** 模型协议 = 语言协议 | 图片协议；配置 UI 按 category 取对应子集。 */
export type Protocol = LangProtocol | ImgProtocol

export function isProtocol(value: unknown): value is Protocol {
  return isLangProtocol(value) || isImgProtocol(value)
}

// —— 类别与模态 ——

/**
 * 模型用途类别。
 *
 * - language：对话与理解（chat completions），可带 image/audio 等多模态**输入**；
 * - image / audio / video：对应模态的**生成**模型（如 /images/generations）。
 *
 * 「理解图片」需要的是 language + image 输入，不是 image 类别——按 category 取模型时
 * 必须同时约束输入模态，否则会把生成模型当理解模型用。
 *
 * 模型服务命名约定（L+X+M = Large X Model）：运行时注入的模型服务统一用三字母缩写——
 * llm=语言模型、lim=图片模型、lvm=视频模型、lam=语音模型；末尾 M 标识「模型服务」，
 * 与图片工具、输入模态等同名概念区分。
 */
export const MODEL_CATEGORIES = ['language', 'image', 'audio', 'video'] as const
export type ModelCategory = (typeof MODEL_CATEGORIES)[number]

export const MODALITIES = ['text', 'image', 'audio', 'video'] as const
export type Modality = (typeof MODALITIES)[number]

export function isModelCategory(value: unknown): value is ModelCategory {
  return typeof value === 'string' && MODEL_CATEGORIES.includes(value as ModelCategory)
}

export function isModality(value: unknown): value is Modality {
  return typeof value === 'string' && MODALITIES.includes(value as Modality)
}

// —— 配置形状 ——

/**
 * 配置模型引用，即 ModelDef.id。
 * 与上游 API 的 modelId 严格区分：聚合厂商可以提供同名模型，只有配置 id 能唯一选中一项。
 */
export type ModelRef = string

export interface ModelDef {
  /** 配置身份；选择、偏好持久化与运行时解析都使用它。 */
  id: string
  /** 上游 API 模型标识，如 "deepseek-chat"；只用于适配器编码，不承担配置身份。 */
  modelId: string
  path: string       // endpoint path，如 "/chat/completions"
  /** 该模型 API 的参数协议；必填，无缺省回退。语言模型取 LangProtocol，图片模型取 ImgProtocol。 */
  protocol: Protocol
  /** 主要任务类别，由用户显式指定。 */
  category: ModelCategory
  /** 模型允许接收的输入模态；多项即支持多模态输入。 */
  inputModalities: Modality[]
}

export interface Vendor {
  id: string
  name: string
  baseURL: string
  /** 环境变量名（不是值），如 "DEEPSEEK_API_KEY"。运行时通过 process.env[apiKeyEnv] 解析。 */
  apiKeyEnv: string
  models: ModelDef[]
}
