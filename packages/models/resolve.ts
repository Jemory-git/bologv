/**
 * 任务域共用的模型解析：厂商/模型查找 + apiKey 解析。
 *
 * 语言与图片分发器以同样方式解析目标，抽到此处避免重复。
 * node-only（process.env）；UI 侧只消费 types.ts / errors.ts，不导入本文件。
 */

import type { ModelDef, ModelRef, Vendor } from './types.ts'

/** 按配置 id 在所有厂商中查找模型；找不到返回 null。 */
export function findModel(vendors: Vendor[], modelRef: ModelRef): { vendor: Vendor; model: ModelDef } | null {
  for (const v of vendors) {
    const m = v.models.find((m) => m.id === modelRef)
    if (m !== undefined) return { vendor: v, model: m }
  }
  return null
}

/** 通过厂商的 apiKeyEnv 环境变量名解析 apiKey；未配置返回 undefined。 */
export function resolveApiKey(vendor: Vendor): string | undefined {
  const envName = vendor.apiKeyEnv?.trim()
  if (!envName) return undefined
  return process.env[envName]
}