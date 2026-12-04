/**
 * 渲染进程事件契约：事件名 → payload。
 *
 * 与 packages/session/events.ts 同构——契约文件声明，发射方（plugin-registry）引用，
 * 根部（main.ts）聚合后传给 createRoot()。契约不写在任何插件的实现文件里，
 * 「有哪些事件、payload 是什么、有没有消费者」才有一处可审计。
 */

import type { CordisEvents } from '@pkg/cordis'

/** 渲染进程事件全集：内核事件 + 插件启停事件。 */
export interface UiPluginEvents extends CordisEvents {
  /** 插件启用完成；payload 是插件 id。 */
  'plugin/enabled': string
  /** 插件停用完成；payload 是插件 id。 */
  'plugin/disabled': string
}
