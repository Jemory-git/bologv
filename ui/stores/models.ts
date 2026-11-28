/**
 * 模型 UI 状态：模型目录 + 使用偏好（各类别默认模型与类别级参数）。
 *
 * 目录与偏好分别来自 models.json / model-preferences.json，打开相关设置时重新加载。
 * 偏好里 defaults 与 params 正交：切换默认模型不会改变类别级生成参数。
 * 所有引用都是 ModelDef.id，而非可能跨厂商重复的上游 modelId。
 */

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getModelPreferences, getVendors, setModelPreferences } from '@ui/http'

import type { ModelPreferences } from '@pkg/models'
import type { ModelCategory, ModelDef, ModelRef, Vendor } from '@pkg/models/types.ts'

/** 模型候选：模型本身 + 所属厂商（展示与分组都需要厂商上下文）。 */
export interface ModelOption {
  vendor: Vendor
  model: ModelDef
}

export function formatModelLabel(option: ModelOption): string {
  return `${option.vendor.name.trim() || '(未命名厂商)'} / ${option.model.modelId}`
}

export const useModelsStore = defineStore('models', () => {
  //states
  const vendors = ref<readonly Vendor[]>([])
  const preferences = ref<ModelPreferences>({ defaults: {}, params: {} })

  //computed
  const chatModels = computed<ModelOption[]>(() => optionsFor('language'))
  const selectedModelRef = computed<ModelRef | null>(() => preferences.value.defaults.language ?? null)
  const selectedModelLabel = computed<string | null>(() => {
    const selected = chatModels.value.find((option) => option.model.id === selectedModelRef.value)
    return selected === undefined ? null : formatModelLabel(selected)
  })

  //methods
  function optionsFor(category: ModelCategory): ModelOption[] {
    return vendors.value.flatMap((vendor) =>
      vendor.models
        .filter((model) => model.category === category)
        .map((model) => ({ vendor, model })),
    )
  }

  /** 同时拉取目录与生效偏好；任一失败都不覆盖当前可用状态。 */
  async function load(): Promise<string | null> {
    const [[, vendorsBody], [, preferencesBody]] = await Promise.all([getVendors(), getModelPreferences()])
    if (vendorsBody.code !== 0) return `加载模型失败：${vendorsBody.msg || 'api error'}`
    if (preferencesBody.code !== 0) return `加载模型偏好失败：${preferencesBody.msg || 'api error'}`

    vendors.value = vendorsBody.data ?? []
    preferences.value = preferencesBody.data ?? { defaults: {}, params: {} }
    return null
  }

  /** 保存完整偏好快照；成功后才更新本地状态，失败由调用方展示。 */
  async function savePreferences(next: ModelPreferences): Promise<string | null> {
    const [, body] = await setModelPreferences(next)
    if (body.code !== 0) return `保存模型偏好失败：${body.msg || 'api error'}`
    preferences.value = next
    return null
  }

  /** 设置某类别的默认模型；保留同类别的参数设置。 */
  async function setDefaultModel(category: ModelCategory, modelRef: ModelRef): Promise<string | null> {
    return savePreferences({
      ...preferences.value,
      defaults: { ...preferences.value.defaults, [category]: modelRef },
    })
  }

  /** 对话模型选择 = 语言类默认模型。 */
  async function selectChatModel(modelRef: ModelRef): Promise<string | null> {
    return setDefaultModel('language', modelRef)
  }

  return {
    vendors,
    preferences,
    chatModels,
    selectedModelRef,
    selectedModelLabel,
    optionsFor,
    load,
    savePreferences,
    setDefaultModel,
    selectChatModel,
  }
})
