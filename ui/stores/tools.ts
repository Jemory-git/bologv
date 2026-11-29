/**
 * 工具 UI 状态：catalog（生效值 + 展示名）+ 用户 settings（持久化原始值）。
 *
 * catalog 是工具展示的唯一来源：对话区取 uiName，配置页取生效 enabled/favorite；
 * 启动时只拉 catalog，工具配置页再补 settings。
 * toggle 即时写回后端并热更新，再拉 catalog 反映最新生效状态；
 * 框架级工具（disableable/favoriteEditable=false）的 toggle 被忽略。
 */

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getToolCatalog, getToolSettings, putToolSettings } from '@ui/http'
import type { ToolCatalogItem, ToolSettings, ToolSettingsEntry } from '@pkg/tools'

export const useToolsStore = defineStore('tools', () => {
  //states
  const catalog = ref<readonly ToolCatalogItem[]>([])
  const settings = ref<ToolSettings>({})
  const saving = ref(false)
  /** 工具名 → 展示名；catalog 变化时重建。 */
  const uiNames = computed(() => new Map(catalog.value.map((item) => [item.name, item.uiName])))

  //methods
  /** 只拉 catalog（展示名 + 生效状态）。对话区展示工具名依赖它，启动时就会调用。 */
  async function loadCatalog(): Promise<string | null> {
    const [err, body] = await getToolCatalog()
    if (err || body.code !== 0) return `加载 catalog 失败：${body.msg || err?.message}`
    catalog.value = body.data?.tools ?? []
    return null
  }

  /** 完整加载：catalog + 用户配置。工具配置页使用。 */
  async function load(): Promise<string | null> {
    const catalogErr = await loadCatalog()
    if (catalogErr !== null) return catalogErr

    const [err, body] = await getToolSettings()
    if (err || body.code !== 0) return `加载 settings 失败：${body.msg || err?.message}`
    settings.value = body.data ?? {}
    return null
  }

  /** 工具名 → 展示名；catalog 未加载或工具已移除时回退到原名。 */
  function uiNameOf(name: string): string {
    return uiNames.value.get(name) ?? name
  }

  /** 切换启用；不可禁用的工具忽略。 */
  async function toggleEnabled(item: ToolCatalogItem): Promise<string | null> {
    if (!item.disableable) return null
    return persist(item.name, { enabled: !item.enabled })
  }

  /** 切换常用；favorite 不可改的工具忽略。 */
  async function toggleFavorite(item: ToolCatalogItem): Promise<string | null> {
    if (!item.favoriteEditable) return null
    return persist(item.name, { favorite: !item.favorite })
  }

  /** 写回用户配置 → 后端热更新 → 重新拉 catalog 反映生效状态。 */
  async function persist(name: string, patch: Partial<ToolSettingsEntry>): Promise<string | null> {
    const current = settings.value[name] ?? { enabled: true, favorite: false }
    settings.value = { ...settings.value, [name]: { ...current, ...patch } }

    saving.value = true
    const [err, body] = await putToolSettings(settings.value)
    if (err || body.code !== 0) {
      saving.value = false
      return `保存失败：${body.msg || err?.message}`
    }
    const [cerr, cbody] = await getToolCatalog()
    saving.value = false
    if (cerr || cbody.code !== 0) return `刷新失败：${cbody.msg || cerr?.message}`
    catalog.value = cbody.data?.tools ?? []
    return null
  }

  return { catalog, saving, load, loadCatalog, uiNameOf, toggleEnabled, toggleFavorite }
})
