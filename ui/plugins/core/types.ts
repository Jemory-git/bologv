/**
 * UI 插件元信息与外置插件 ABI。
 *
 * 清单有两个来源，用 origin 区分：
 *   builtin  —— 编译期静态插件，plugin 字段直接可 use；
 *   external —— 运行时从 userData/plugins 发现，启用时才 import 代码。
 * 两种来源共用同一条启停生命周期（见 plugin-registry.ts）。
 */

import type { Component } from 'vue'
import type { Plugin } from '@pkg/cordis'
import type { ExternalVueApi } from './vue-api.ts'

interface UiPluginBase {
  id: string
  label: string
  description?: string
}

export interface BuiltinPluginMeta extends UiPluginBase {
  origin: 'builtin'
  plugin: Plugin
  /** 固定插件由 registry 启动时统一 use，不可停用。 */
  fixed: boolean
  /** 持久化缺失时的初始启用状态（仅可切换插件有效）。 */
  defaultEnabled?: boolean
}

export interface ExternalPluginMeta extends UiPluginBase {
  origin: 'external'
  version?: string
  /** 入口文件名，相对插件目录；URL 由 external.ts 统一拼接。 */
  entry: string
}

export type UiPluginMeta = BuiltinPluginMeta | ExternalPluginMeta

// —— 外置插件 ABI ——

/** DOM 模式：插件拿到宿主提供的容器，自己往里写；返回的函数在视图卸载时调用。 */
export type ExternalPanelMount = (el: HTMLElement) => void | (() => void)

/**
 * 视图内容二选一，所有插槽条目共用：
 *   mount     —— 纯 DOM，插件完全掌控容器内容；
 *   component —— Vue 组件，由宿主渲染，组件内使用 host.vue 的运行时。
 */
export type ExternalViewOptions =
  | { mount: ExternalPanelMount; component?: never }
  | { component: Component; mount?: never }

/**
 * 注册参数：视图内容必填；写入 pair 插槽时还需 id 与 label（由宿主按插槽类型校验）。
 * id 插件内唯一即可，宿主会加上插件前缀，避免与内置条目冲突。
 */
export type ExternalRegisterOptions = ExternalViewOptions & {
  readonly id?: string
  readonly label?: string
}

/** ExternalViewHost 的 props；mount 与 component 互斥，由宿主注册时校验。 */
export interface ExternalViewHostProps {
  mount?: ExternalPanelMount
  component?: Component
}

/** 外置插件能看到的全部能力；这不是沙箱边界（信任模型见 external.ts）。 */
export interface ExternalHost {
  readonly id: string
  readonly version: string
  /** 宿主这一份 Vue 运行时；插件不能写裸 'vue' 导入，必须从这里取。 */
  readonly vue: ExternalVueApi
  readonly ui: {
    /**
     * 往插槽注册条目。slot 取插槽清单（SLOT_CATALOG）中的 id，且该插槽需对外置插件开放。
     * pair 插槽（一个入口 + 一个视图，如 sidebar.panels）额外需要 id 与 label；
     * list / single 插槽只需视图内容。
     */
    register(slot: string, options: ExternalRegisterOptions): void
    /** 注入全局样式，随插件停用一起移除（外置插件没有构建步骤，也没有 SFC 样式块）。 */
    injectStyle(css: string): void
  }
  log(...args: unknown[]): void
}

export interface ExternalPluginModule {
  apply(host: ExternalHost): void | Promise<void>
}
