/**
 * 主进程插件注册表的对外契约。
 *
 * 两根正交的轴，不要混为一谈：
 *   - fixed：能否停用。基础插件启动即启用，且不提供停用入口；
 *   - origin：能否卸载。builtin 随包编译；market 由市场装入，卸载 = 停用 + 删文件。
 * 当前只有 builtin；市场迭代只需让扫描层产出 origin: 'market' 的条目，本契约不再变。
 *
 * 注册表只负责「按清单装配 / 启停子插件」，不关心插件提供什么能力；
 * 状态直接取子 ctx 的 state，避免再维护一套并行的生命周期。
 */

import type { Plugin, PluginState } from '@pkg/cordis'

/** 主进程插件的来源：随包编译，或从市场装入（可卸载）。 */
export type MainPluginOrigin = 'builtin' | 'market'

/** 清单条目：一个主进程插件的装配参数。 */
export interface MainPluginEntry {
  /** 稳定 id；缺省取 plugin.name。 */
  id?: string
  /** 展示名；面向插件页与启动日志。 */
  label: string
  description?: string
  plugin: Plugin
  config?: Record<string, unknown>
  /** 来源；缺省 builtin。市场扫描出的条目必须显式设为 market。 */
  origin?: MainPluginOrigin
  /** 基础插件：启动时启用，且不提供停用入口。 */
  fixed?: boolean
  /** 可切换插件启动时是否启用；默认 false。 */
  defaultEnabled?: boolean
}

/** 注册表装配参数。 */
export interface MainPluginsConfig {
  entries: MainPluginEntry[]
}

/** 对外汇报的状态；idle 表示从未装配，与内核的 disposed 区分。 */
export type MainPluginStatus = PluginState | 'idle'

export interface MainPluginInfo {
  id: string
  label: string
  description?: string
  origin: MainPluginOrigin
  fixed: boolean
  enabled: boolean
  status: MainPluginStatus
  /** 最近一次启停失败的原因；操作成功后清除。 */
  error?: string
}

/** 注册表服务：插件页与 HTTP 路由的唯一入口。 */
export interface MainPluginsService {
  /** 按清单顺序返回全部条目及其当前状态。 */
  list(): MainPluginInfo[]
  /** 按 id 查询；未登记返回 undefined。 */
  get(id: string): MainPluginInfo | undefined
  /** 启用；失败原因记入 error，不抛出。 */
  enable(id: string): Promise<void>
  /** 停用；fixed 条目直接忽略。 */
  disable(id: string): Promise<void>
  /** 已启用则停用，反之启用。 */
  toggle(id: string): Promise<void>
  /** 是否处于 pending / loading / active。 */
  isEnabled(id: string): boolean
}

export const MAIN_PLUGINS_SERVICE_NAME = 'mainPlugins'
