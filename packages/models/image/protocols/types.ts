/**
 * 图片协议适配器接缝：把统一的生图契约翻译成某一阵营的线上协议。
 *
 * 纯模块，不认识 Cordis、不发请求。与语言适配器的关键差异是「调用模式」：
 *   - sync：单发请求即得结果（headers / encode / decode）；
 *   - async：提交任务拿 taskId，再轮询任务端点（decodeSubmit / poll）。
 * 模式决定端点、请求头与解码形状，故作为判别联合的标签而非独立字段。
 * 轮询循环只在分发器（../plugin.ts）实现一次，适配器只描述「怎么问、怎么读」。
 */

import type { ImageGenRequest, ImageGenResult } from '../types.ts'

/** 一次轮询的解码结果：继续等 / 拿结果 / 失败。 */
export type ImageTaskPoll =
  | { status: 'pending' }
  | { status: 'succeeded'; result: ImageGenResult }
  | { status: 'failed'; message: string }

export type ImageAdapter =
  | {
      mode: 'sync'
      headers(apiKey: string): Record<string, string>
      encode(request: ImageGenRequest, modelId: string): Record<string, unknown>
      /** 原始响应 → ImageGenResult（形状不可信，非法即抛 ModelResponseError）。 */
      decode(raw: unknown): ImageGenResult
    }
  | {
      mode: 'async'
      /** 提交任务的请求头（含异步开关等协议私有头）。 */
      headers(apiKey: string): Record<string, string>
      encode(request: ImageGenRequest, modelId: string): Record<string, unknown>
      /** 提交响应 → taskId（形状不可信，非法即抛 ModelResponseError）。 */
      decodeSubmit(raw: unknown): string
      poll: {
        /** 任务查询端点 path（相对 baseURL）。 */
        path(taskId: string): string
        /** 任务查询请求头（可能与提交不同）。 */
        headers(apiKey: string): Record<string, string>
        /** 任务查询响应 → 轮询状态。 */
        decode(raw: unknown): ImageTaskPoll
      }
    }

export type AsyncImageAdapter = Extract<ImageAdapter, { mode: 'async' }>