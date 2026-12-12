/**
 * 图片生成任务契约：生图能力接缝的 Service Definition。
 *
 * 这里刻意「只有契约、没有实现」：定义方不关心谁来实现。
 * 纯类型 + 常量，不得引入 node-only 模块（UI 侧也消费这份）。
 *
 * 同步/异步是协议适配器的内部编排差异（见 protocols/types.ts），
 * 对调用方透明：generate 一律返回最终结果。
 * 调用参数形状复用 ImageParams；省略时由分发器补上「图片类别」的全局默认值。
 */

import type { ModelCallLogs } from '@pkg/log/types.ts'
import type { ImageParams } from '../params.ts'
import type { ModelRef } from '../types.ts'

// —— 生图契约 ——

/** 参考图输入：URL 直传或 base64 内嵌，由适配器翻译成各家格式。 */
export type ImageInput =
  | { kind: 'url'; url: string }
  | { kind: 'base64'; mimeType: string; data: string }

export interface ImageGenRequest extends ImageParams {
  /** 配置模型引用（ModelDef.id）；省略时使用图片类默认模型。 */
  modelRef?: ModelRef
  prompt: string
  /** 参考图（图生图）；不支持参考图的协议会明确报错。 */
  images?: ImageInput[]
  /**
   * 模型调用日志：由调用方（持有 session 上下文）注入两路句柄——
   * http 写 HTTP 调用记录，model 写 generate 元信息；不传则两路都不记。
   * 图片分发器不自行取全局 logger，不回退到 app.log。
   */
  logs?: ModelCallLogs
}

/** 单张生成图：url 与 base64 数据至少居其一，其余为可选元信息。 */
export interface GeneratedImage {
  url?: string
  mimeType?: string
  /** base64 编码的图像数据（不含 data URL 前缀）。 */
  data?: string
  width?: number
  height?: number
}

export interface ImageGenResult {
  images: GeneratedImage[]
}

/** 图片模型服务唯一需要实现的接口。 */
export interface LIMService {
  generate(request: ImageGenRequest): Promise<ImageGenResult>
}

export const LIM_SERVICE_NAME = 'lim'