/**
 * 图片模型分发器：唯一 provide(LIM_SERVICE_NAME)。
 *
 * 职责链：默认模型/参数解析 → findModel → resolveApiKey → 按 protocol 选适配器
 * → encode → fetchModel → 同步：decode 即返回 / 异步：decodeSubmit + pollTask。
 *
 * 配置按请求时点读取，不是 boot 快照：设置修改即时生效。
 * 调用方省略 modelRef 时使用图片类默认模型；
 * 参数优先级：请求显式值 > 图片类别全局默认参数（preferences.params.image） > 协议默认值。
 * 参数与选中哪个模型无关，切换默认模型不会改变出图规格。
 * apiKey 通过环境变量名（apiKeyEnv）解析，不存明文。
 *
 * 轮询循环只在这里实现一次：适配器描述轮询端点与解码，
 * 节奏与预算由分发器统一掌控，对调用方透明（generate 一律返回最终结果）。
 */

import type { PluginObject } from '@pkg/cordis'
import { fetchJson, fetchModel } from '@pkg/http'
import type { ModelConfig } from '@pkg/http'
import type { ScopedLog } from '@pkg/log/types.ts'
import { ApiKeyMissingError, isImgProtocol, ModelNotFoundError, ModelResponseError, throwTranslated, UpstreamError } from '@pkg/models'
import type { ImageParams, ModelPreferences, Vendor } from '@pkg/models'
import { findModel, resolveApiKey } from '../resolve.ts'
import { LIM_SERVICE_NAME } from './types.ts'
import type { ImageGenRequest, ImageGenResult, LIMService } from './types.ts'
import { adapters } from './protocols/index.ts'
import type { AsyncImageAdapter } from './protocols/types.ts'

interface PluginConfig {
  /** 厂商配置读取器，由组合根注入；每次 generate 读取最新配置。 */
  getVendors: () => Promise<Vendor[]>
  /** 生效偏好读取器；已剔除失效引用并补齐缺省默认模型。 */
  getModelPreferences: () => Promise<ModelPreferences>
}

// —— 轮询节奏与预算 ——

/** 两次轮询的间隔。 */
const POLL_INTERVAL_MS = 5_000
/** 单次轮询请求的超时。 */
const POLL_TIMEOUT_MS = 30_000
/** 提交到拿结果的总预算，超出按失败处理。 */
const TASK_BUDGET_MS = 10 * 60_000

export const plugin: PluginObject = {
  name: 'image',
  apply(ctx, config) {
    const { getVendors, getModelPreferences } = (config ?? {}) as unknown as PluginConfig
    if (typeof getVendors !== 'function') {
      throw new Error('image: config.getVendors is required')
    }
    if (typeof getModelPreferences !== 'function') {
      throw new Error('image: config.getModelPreferences is required')
    }

    const service: LIMService = {
      async generate(request: ImageGenRequest) {
        const [vendors, preferences] = await Promise.all([getVendors(), getModelPreferences()])
        const modelRef = request.modelRef ?? preferences.defaults.image
        if (modelRef === undefined) {
          throw new ModelNotFoundError('没有可用的图片模型，请在「配置模型」中添加')
        }

        const target = findModel(vendors, modelRef)
        if (target === null) {
          throw new ModelNotFoundError(`找不到模型配置 ${modelRef}，请在「模型偏好」中重新选择`)
        }

        const apiKey = resolveApiKey(target.vendor)
        if (!apiKey) {
          throw new ApiKeyMissingError(
            `环境变量 ${target.vendor.apiKeyEnv} 未设置。请在系统环境变量中配置该密钥后重启应用。`,
          )
        }

        // 协议守卫：语言等非图片协议的模型不能用于生图。
        const protocol = target.model.protocol
        if (!isImgProtocol(protocol)) {
          throw new ModelNotFoundError(`模型 ${target.model.modelId} 不是图片模型，不能用于生图`)
        }
        const adapter = adapters[protocol]

        const modelConfig: ModelConfig = {
          baseURL: target.vendor.baseURL,
          apiKey,
          path: target.model.path,
        }
        // 日志由调用方注入（request.logs）：generate 元信息写 logs.model（<sessionDir>/model.log），
        // 后续 HTTP 记录写 logs.http（<sessionDir>/http.log）；不传则两路都不记。
        // 用 info 级：请求没发出去时（encode 抛错、参数非法）不会有 HTTP 记录，
        // 这一条是「模型/协议/参考图」仅存的线索。
        request.logs?.model.info('generate', {
          model: target.model.modelId,
          protocol,
          mode: adapter.mode,
          references: (request.images || []).map(c => c.kind === 'base64' ? 'b64 string' : c.url),
        })

        const body = adapter.encode(withCategoryDefaults(request, preferences.params.image), target.model.modelId)
        const raw = await fetchModel(modelConfig, { body, headers: adapter.headers(apiKey), log: request.logs?.http })
          .catch(throwTranslated)

        if (adapter.mode === 'sync') {
          return adapter.decode(raw)
        }
        const taskId = adapter.decodeSubmit(raw)
        return pollTask(adapter, modelConfig, taskId, request.logs?.http)
      },
    }

    ctx.provide<LIMService>(LIM_SERVICE_NAME, service)
  },
}

/** 合并图片类别的全局默认参数；请求显式值（包括 watermark: false）优先。 */
function withCategoryDefaults(request: ImageGenRequest, defaults: ImageParams | undefined): ImageGenRequest {
  if (defaults === undefined) return request
  return {
    ...request,
    size: request.size ?? defaults.size,
    watermark: request.watermark ?? defaults.watermark,
  }
}

/** 轮询任务端点直到成功 / 失败 / 预算耗尽；轮询循环的唯一实现。 */
async function pollTask(
  adapter: AsyncImageAdapter,
  config: ModelConfig,
  taskId: string,
  log: ScopedLog | undefined,
): Promise<ImageGenResult> {
  const url = `${config.baseURL.replace(/\/+$/, '')}${adapter.poll.path(taskId)}`
  const headers = adapter.poll.headers(config.apiKey)
  const deadline = Date.now() + TASK_BUDGET_MS

  for (;;) {
    if (Date.now() >= deadline) {
      throw new UpstreamError(`图片生成任务超时（task ${taskId}），请稍后重试`, 504)
    }
    const raw = await fetchJson<unknown>(url, {
      method: 'GET',
      headers,
      timeoutMs: POLL_TIMEOUT_MS,
      log,
    }).catch(throwTranslated)
    const state = adapter.poll.decode(raw)
    if (state.status === 'succeeded') return state.result
    if (state.status === 'failed') {
      throw new ModelResponseError(`图片生成任务失败: ${state.message}`)
    }
    await sleep(POLL_INTERVAL_MS)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}