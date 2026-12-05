/**
 * 插件行的纯展示模型：把三种来源（内置 / 外置 / 主进程）收敛成同一份视图数据，
 * 让 PluginRow.vue 只认这一个形状，三处复用同一份模板与样式。
 *
 * 状态语义（status / statusTone）只由主进程 Tab 填充；内置 / 外置不设置，
 * 它们的「是否启用」只靠左侧圆点与开关表达，避免重复信息。
 */
import type { UiPluginMeta } from '@ui/plugins/core/types.ts'

export interface PluginRowTag {
  text: string
  /** 强调色标签（外置 / 版本号 / 主进程）；默认次级灰。 */
  accent?: boolean
}

export type PluginRowStatusTone = 'ok' | 'accent' | 'fail'

export interface PluginRowView {
  id: string
  label: string
  description?: string
  /** 固定项：弱化展示且不渲染开关。 */
  fixed?: boolean
  tags: PluginRowTag[]
  /** 主进程状态文案（运行中 / 装配中 / 已停用 …）；内置 / 外置不填。 */
  status?: string
  /** 状态文案着色；不填取次级灰。 */
  statusTone?: PluginRowStatusTone
  /** 是否渲染「重载」按钮（仅外置）。 */
  reloadable?: boolean
}

/** UI 插件元信息 → 行视图；来源差异（origin / version / fixed）在这里折叠。 */
export function toRowView(meta: UiPluginMeta): PluginRowView {
  if (meta.origin === 'external') {
    return {
      id: meta.id,
      label: meta.label,
      ...(meta.description === undefined ? {} : { description: meta.description }),
      tags: [
        { text: '外置', accent: true },
        ...(meta.version ? [{ text: `v${meta.version}`, accent: true }] : []),
      ],
      reloadable: true,
    }
  }
  return {
    id: meta.id,
    label: meta.label,
    ...(meta.description === undefined ? {} : { description: meta.description }),
    fixed: meta.fixed,
    tags: [],
  }
}
