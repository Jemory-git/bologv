/**
 * 模型使用偏好读写：model-preferences.json。
 *
 * 两个字段互相正交：
 *   - defaults：各类别选哪个模型，可随时切换；
 *   - params：类别级默认调用参数，对同类全部模型生效，切换模型不改变。
 * 读取容忍模型被删除或改类别（清理失效默认并回退到首个同类模型）；
 * 写入是严格边界：默认模型必须指向存在且类别匹配的配置 id，参数必须形状合法。
 */

import { join } from 'node:path'
import type { ImageParams, ModelParams, ModelPreferences } from '@pkg/models'
import { MODEL_CATEGORIES, isModelCategory } from '@pkg/models/types.ts'
import type { ModelCategory, ModelRef, Vendor } from '@pkg/models/types.ts'
import { APP_PATHS } from '../paths.ts'
import { readJsonFile, writeJsonFile } from './json-file.ts'
import { loadModels } from './models.ts'

const MODEL_PREFERENCES_FILE = join(APP_PATHS.settingsDir, 'model-preferences.json')

function emptyPreferences(): ModelPreferences {
  return { defaults: {}, params: {} }
}

/** 读取生效偏好：失效引用不阻断使用，缺省默认模型在此补齐。 */
export async function loadModelPreferences(): Promise<ModelPreferences> {
  const [stored, vendors] = await Promise.all([
    readJsonFile(MODEL_PREFERENCES_FILE, emptyPreferences(), parsePreferencesShape),
    loadModels(),
  ])
  return normalizePreferences(stored, vendors)
}

/** PUT 边界：形状与跨配置引用都合法才允许保存。 */
export function parseModelPreferences(raw: unknown, vendors: Vendor[]): ModelPreferences {
  const preferences = parsePreferencesShape(raw)
  const models = new Map(vendors.flatMap((vendor) => vendor.models.map((model) => [model.id, model] as const)))

  for (const [category, modelRef] of Object.entries(preferences.defaults)) {
    const model = models.get(modelRef)
    if (model === undefined || model.category !== category) {
      throw new Error(`default model "${modelRef}" does not match category "${category}"`)
    }
  }
  return preferences
}

export async function saveModelPreferences(preferences: ModelPreferences): Promise<void> {
  await writeJsonFile(MODEL_PREFERENCES_FILE, preferences)
}

/** 解析某类别的生效默认模型；无可用模型返回 undefined。 */
export async function resolveDefaultModelRef(category: ModelCategory): Promise<ModelRef | undefined> {
  const preferences = await loadModelPreferences()
  return preferences.defaults[category]
}

// —— 生效值推导 ——

function normalizePreferences(stored: ModelPreferences, vendors: Vendor[]): ModelPreferences {
  const models = vendors.flatMap((vendor) => vendor.models)
  const byId = new Map(models.map((model) => [model.id, model]))
  const defaults: ModelPreferences['defaults'] = {}

  for (const category of MODEL_CATEGORIES) {
    const configured = stored.defaults[category]
    const configuredModel = configured !== undefined ? byId.get(configured) : undefined
    const fallback = models.find((model) => model.category === category)?.id
    const selected = configuredModel?.category === category ? configuredModel.id : fallback
    if (selected !== undefined) defaults[category] = selected
  }
  return { defaults, params: stored.params }
}

// —— 形状校验 ——

function parsePreferencesShape(raw: unknown): ModelPreferences {
  const record = asRecord(raw, 'model preferences')
  const defaultsRaw = record.defaults === undefined ? {} : asRecord(record.defaults, 'defaults')

  const defaults: ModelPreferences['defaults'] = {}
  for (const [category, value] of Object.entries(defaultsRaw)) {
    if (!isModelCategory(category)) throw new Error(`unknown default category "${category}"`)
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`default "${category}" must be a non-empty model reference`)
    }
    defaults[category] = value
  }

  const params = record.params === undefined ? {} : parseModelParams(record.params, 'params')
  return { defaults, params }
}

function parseModelParams(raw: unknown, field: string): ModelParams {
  const record = asRecord(raw, field)
  for (const key of Object.keys(record)) {
    if (key !== 'image') throw new Error(`${field} has unknown field "${key}"`)
  }
  return record.image === undefined ? {} : { image: parseImageParams(record.image, `${field}.image`) }
}

function parseImageParams(raw: unknown, field: string): ImageParams {
  const record = asRecord(raw, field)
  for (const key of Object.keys(record)) {
    if (key !== 'size' && key !== 'watermark') throw new Error(`${field} has unknown field "${key}"`)
  }

  const params: ImageParams = {}
  if (record.size !== undefined) {
    const size = asRecord(record.size, `${field}.size`)
    params.size = {
      width: asPositiveInteger(size.width, `${field}.size.width`),
      height: asPositiveInteger(size.height, `${field}.size.height`),
    }
  }
  if (record.watermark !== undefined) {
    if (typeof record.watermark !== 'boolean') throw new Error(`${field}.watermark must be a boolean`)
    params.watermark = record.watermark
  }
  return params
}

function asPositiveInteger(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
    throw new Error(`${field} must be a positive integer`)
  }
  return raw
}

function asRecord(raw: unknown, field: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${field} must be an object`)
  }
  return raw as Record<string, unknown>
}