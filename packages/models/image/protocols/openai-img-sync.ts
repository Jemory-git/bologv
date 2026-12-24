/**
 * OpenAI Images 协议适配器（同步单发，字节 Seedream 等兼容端点通用）。
 *
 * encode：扁平 body { model, prompt, image?, size?, response_format, watermark }；
 * decode：data[] → GeneratedImage[]（url / b64_json + size + output_format）。
 */

import { ModelResponseError } from '@pkg/models'
import type { GeneratedImage, ImageGenRequest, ImageInput } from '../types.ts'
import type { ImageAdapter } from './types.ts'

// —— 协议内部类型（不暴露给上层）——

interface OpenAIImageItem {
  url?: string
  b64_json?: string
  /** "宽x高"，如 "2048x2048"。 */
  size?: string
  output_format?: string
}

interface OpenAIImageResponse {
  data?: OpenAIImageItem[]
}

// —— 适配器 ——

export const openaiImgSync: ImageAdapter = {
  mode: 'sync',

  headers(apiKey) {
    return { Authorization: `Bearer ${apiKey}` }
  },

  encode(request, modelId) {
    return {
      model: modelId,
      prompt: request.prompt,
      image: toImageParam(request.images),
      size: request.size !== undefined ? `${request.size.width}x${request.size.height}` : undefined,
      response_format: 'url',
      watermark: request.watermark ?? false,
    }
  },

  decode(raw) {
    const data = (raw as OpenAIImageResponse | undefined)?.data
    if (!Array.isArray(data) || data.length === 0) {
      throw new ModelResponseError('openai-img-sync: 响应缺少非空 data 数组')
    }
    return { images: data.map(toGeneratedImage) }
  },
}

// —— encode 辅助 ——

/** 参考图：1 张 → string，多张 → string[]；base64 转 data URL（格式须小写）。 */
function toImageParam(images: ImageInput[] | undefined): string | string[] | undefined {
  if (images === undefined || images.length === 0) return undefined
  const urls = images.map((img) =>
    img.kind === 'url' ? img.url : `data:${img.mimeType};base64,${img.data}`,
  )
  return urls.length === 1 ? urls[0]! : urls
}

// —— decode 辅助 ——

function toGeneratedImage(item: OpenAIImageItem): GeneratedImage {
  const image: GeneratedImage = {}
  if (typeof item.url === 'string') image.url = item.url
  if (typeof item.b64_json === 'string') image.data = item.b64_json
  if (image.url === undefined && image.data === undefined) {
    throw new ModelResponseError('openai-img-sync: data 项缺少 url 与 b64_json')
  }

  const size = parseSize(item.size)
  if (size !== undefined) {
    image.width = size.width
    image.height = size.height
  }
  if (item.output_format === 'png' || item.output_format === 'jpeg') {
    image.mimeType = `image/${item.output_format}`
  }
  return image
}

/** "2048x2048" → 宽高；形状不符返回 undefined（元信息尽力而为，不阻断结果）。 */
function parseSize(raw: string | undefined): { width: number; height: number } | undefined {
  if (typeof raw !== 'string') return undefined
  const match = /^(\d+)x(\d+)$/.exec(raw)
  if (match === null) return undefined
  return { width: Number(match[1]), height: Number(match[2]) }
}