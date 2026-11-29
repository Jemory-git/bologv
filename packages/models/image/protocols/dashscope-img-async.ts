/**
 * DashScope 异步生图协议适配器（千问 qwen-image 系列）。
 *
 * 提交：POST 带 X-DashScope-Async: enable，body 为 input.messages + parameters；
 * 轮询：GET /tasks/{task_id}，解码 output.task_status。
 * 本协议仅支持文生图（content 只允许单个 text 段），传参考图会报错。
 */

import { ModelRequestError, ModelResponseError } from '@pkg/models'
import type { ImageGenRequest } from '../types.ts'
import type { ImageAdapter, ImageTaskPoll } from './types.ts'

// —— 协议内部类型（不暴露给上层）——

interface DashScopeSubmitResponse {
  output?: { task_id?: string }
}

interface DashScopeTaskResponse {
  output?: {
    task_status?: string
    code?: string
    message?: string
    results?: Array<{ url?: string }>
  }
}

// —— 适配器 ——

export const dashscopeImgAsync: ImageAdapter = {
  mode: 'async',

  headers(apiKey) {
    return {
      Authorization: `Bearer ${apiKey}`,
      'X-DashScope-Async': 'enable',
    }
  },

  encode(request, modelId) {
    if (request.images !== undefined && request.images.length > 0) {
      throw new ModelRequestError('当前图片模型仅支持文生图，不能传入参考图')
    }
    return {
      model: modelId,
      input: {
        messages: [{ role: 'user', content: [{ text: request.prompt }] }],
      },
      parameters: {
        // DashScope 尺寸方言是 "宽*高"（区别于 OpenAI 系的 "宽x高"）。
        size: request.size !== undefined ? `${request.size.width}*${request.size.height}` : undefined,
        watermark: request.watermark ?? false,
      },
    }
  },

  decodeSubmit(raw) {
    const taskId = (raw as DashScopeSubmitResponse | undefined)?.output?.task_id
    if (typeof taskId !== 'string' || taskId === '') {
      throw new ModelResponseError('dashscope-img-async: 提交响应缺少 output.task_id')
    }
    return taskId
  },

  poll: {
    path(taskId) {
      return `/tasks/${taskId}`
    },

    headers(apiKey) {
      return { Authorization: `Bearer ${apiKey}` }
    },

    decode(raw): ImageTaskPoll {
      const output = (raw as DashScopeTaskResponse | undefined)?.output
      const status = output?.task_status

      if (status === 'PENDING' || status === 'RUNNING') {
        return { status: 'pending' }
      }

      if (status === 'SUCCEEDED') {
        const results = output?.results
        if (!Array.isArray(results) || results.length === 0) {
          throw new ModelResponseError('dashscope-img-async: 成功任务缺少非空 results 数组')
        }
        return {
          status: 'succeeded',
          result: {
            images: results.map((r) => {
              if (typeof r.url !== 'string') {
                throw new ModelResponseError('dashscope-img-async: results 项缺少 url')
              }
              return { url: r.url }
            }),
          },
        }
      }

      if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
        return { status: 'failed', message: output?.message ?? output?.code ?? status }
      }

      throw new ModelResponseError(`dashscope-img-async: 未知 task_status "${String(status)}"`)
    },
  },
}