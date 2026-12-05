/**
 * 主进程插件注册表：把「装配哪些主进程插件」变成可运行时启停的清单。
 *
 * 与 UI 的 plugin-registry 同一套生命周期，但对象是主进程插件：
 *   enable  → ctx.use(entry.plugin, entry.config) → 记下子 ctx
 *   disable → 子 ctx.dispose() → 子插件的贡献逆序回收
 *
 * 三条边界：
 *   - 启停失败不抛给调用方，记进 errors，由插件页按行展示；
 *   - 同一插件的启停串行（pending），重复点击不会产生两个子 ctx；
 *   - fixed 条目只允许启动时启用，disable / toggle 直接忽略。
 *
 * 不持久化开关：重启回到清单里的 defaultEnabled，示例保持纯粹。
 * 市场迭代只在 entries 来源上做加法（静态清单 + 扫描结果），本插件职责不变。
 */

import { errorMessage } from '@pkg/errors'
import { MAIN_PLUGINS_SERVICE_NAME } from './types.ts'
import type { Context, Plugin, PluginObject } from '@pkg/cordis'
import type {
  MainPluginEntry,
  MainPluginInfo,
  MainPluginOrigin,
  MainPluginStatus,
  MainPluginsConfig,
  MainPluginsService,
} from './types.ts'

/** 校验并补齐默认值后的清单条目：id 与 origin 一定存在。 */
interface ResolvedEntry {
  id: string
  label: string
  description?: string
  plugin: Plugin
  config?: Record<string, unknown>
  origin: MainPluginOrigin
  fixed: boolean
  defaultEnabled: boolean
}

export const plugin: PluginObject = {
  name: 'main-plugins',
  async apply(ctx, config) {
    const entries = resolveEntries((config ?? {}) as unknown as MainPluginsConfig)
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    /** id → 当前子 ctx；disposed 的引用保留，用于展示「已停用」。 */
    const contexts = new Map<string, Context<any>>()
    /** 正在启停中的 id：await 期间拒绝重入。 */
    const pending = new Set<string>()
    const errors = new Map<string, string>()

    // —— 查询 ——

    const isEnabled = (id: string): boolean => {
      const pluginCtx = contexts.get(id)
      if (pluginCtx === undefined) return false
      return pluginCtx.state === 'pending'
        || pluginCtx.state === 'loading'
        || pluginCtx.state === 'active'
    }

    const info = (entry: ResolvedEntry): MainPluginInfo => {
      const pluginCtx = contexts.get(entry.id)
      // 装配失败时没有子 ctx 可查；errors 有值即视为 failed。
      const status: MainPluginStatus = pluginCtx?.state ?? (errors.has(entry.id) ? 'failed' : 'idle')
      const error = errors.get(entry.id)
      return {
        id: entry.id,
        label: entry.label,
        ...(entry.description === undefined ? {} : { description: entry.description }),
        origin: entry.origin,
        fixed: entry.fixed,
        enabled: isEnabled(entry.id),
        status,
        ...(error === undefined ? {} : { error }),
      }
    }

    // —— 生命周期 ——

    const enable = async (id: string): Promise<void> => {
      const entry = byId.get(id)
      if (entry === undefined || pending.has(id)) return
      const current = contexts.get(id)
      // 已在装配 / 运行中：no-op；failed / disposed 的旧 ctx 丢弃后重装。
      if (current !== undefined && current.state !== 'failed' && current.state !== 'disposed') return
      if (current !== undefined) contexts.delete(id)

      pending.add(id)
      errors.delete(id)
      try {
        const pluginCtx = await ctx.use(entry.plugin, entry.config)
        // 装配期间被级联停用（如依赖撤下）：不保留已失效的引用。
        if (pluginCtx.state === 'disposed') {
          errors.set(id, '启用过程中被停用')
          return
        }
        contexts.set(id, pluginCtx)
      } catch (error) {
        errors.set(id, `启用失败：${errorMessage(error)}`)
      } finally {
        pending.delete(id)
      }
    }

    const disable = async (id: string): Promise<void> => {
      const entry = byId.get(id)
      if (entry === undefined || entry.fixed || pending.has(id)) return
      const pluginCtx = contexts.get(id)
      if (pluginCtx === undefined) return

      pending.add(id)
      errors.delete(id)
      try {
        await pluginCtx.dispose()
      } catch (error) {
        errors.set(id, `停用失败：${errorMessage(error)}`)
      } finally {
        pending.delete(id)
      }
      // 不删 contexts：已 disposed 的 ctx 让插件页显示「已停用」而不是「未启用」。
    }

    const toggle = async (id: string): Promise<void> => {
      const entry = byId.get(id)
      if (entry === undefined || entry.fixed) return
      if (isEnabled(id)) await disable(id)
      else await enable(id)
    }

    const service: MainPluginsService = {
      list: () => entries.map(info),
      get: (id) => {
        const entry = byId.get(id)
        return entry === undefined ? undefined : info(entry)
      },
      enable,
      disable,
      toggle,
      isEnabled,
    }

    // 服务先提供：未来若有插件 inject 注册表服务，不必等默认插件装配完。
    ctx.provide<MainPluginsService>(MAIN_PLUGINS_SERVICE_NAME, service)
    // 先登记清理，保证它在子插件 disposer 之后执行（effect 逆序回收）。
    ctx.effect(() => {
      contexts.clear()
      pending.clear()
      errors.clear()
    })
    // 默认启用项并发装配；单个失败只记错误，不影响其他插件。
    await Promise.all(
      entries
        .filter((entry) => entry.fixed || entry.defaultEnabled)
        .map((entry) => enable(entry.id)),
    )
  },
}

/** 校验清单形状并补齐默认值；配置来自组合根，出错应直接暴露而不是静默跳过。 */
function resolveEntries(options: MainPluginsConfig): ResolvedEntry[] {
  if (!Array.isArray(options.entries)) {
    throw new Error('main-plugins: config.entries must be an array')
  }

  const seen = new Set<string>()
  return options.entries.map((entry) => {
    if (entry === null || typeof entry !== 'object') {
      throw new Error('main-plugins: entry must be an object')
    }
    const raw: unknown = entry.plugin
    if (typeof raw !== 'function' && (typeof raw !== 'object' || raw === null)) {
      throw new Error('main-plugins: entry.plugin is required')
    }
    const plugin = raw as Plugin

    const id = entry.id ?? plugin.name
    if (typeof id !== 'string' || id === '') {
      throw new Error('main-plugins: entry id is required')
    }
    if (seen.has(id)) {
      throw new Error(`main-plugins: duplicate plugin id "${id}"`)
    }
    if (typeof entry.label !== 'string' || entry.label === '') {
      throw new Error(`main-plugins: label of "${id}" is required`)
    }
    const origin = entry.origin ?? 'builtin'
    if (origin !== 'builtin' && origin !== 'market') {
      throw new Error(`main-plugins: invalid origin of "${id}"`)
    }
    seen.add(id)

    return {
      id,
      label: entry.label,
      ...(entry.description === undefined ? {} : { description: entry.description }),
      plugin,
      ...(entry.config === undefined ? {} : { config: entry.config }),
      origin,
      fixed: entry.fixed === true,
      defaultEnabled: entry.defaultEnabled === true,
    }
  })
}
