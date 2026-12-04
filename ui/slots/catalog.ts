/**
 * 插槽清单 —— 插件页「可用插槽」与外部 ABI 派发的唯一数据源。
 *
 * 元信息写在各个插槽定义处，这里只做聚合：新增插槽 = 定义处补 meta + 这里加一行。
 * 顺序即展示顺序：外置插件可用的排最前，其余按界面位置从上到下。
 */
import { sidebarPanels } from './pair/sidebar-panels.ts'
import { appHeaderLeft, appHeaderRight } from './list/app-header.ts'
import { chatHeaderActions } from './list/chat-header-actions.ts'
import { chatComposerActions } from './list/chat-composer-actions.ts'
import { statusbarItems } from './list/statusbar-items.ts'
import { adPositionSlot } from './single/ad-position.ts'

import type { SlotDescriptor } from './types.ts'

/** 全部插槽实例；顺序即展示顺序。Registry Pattern（注册表模式） */
const SLOTS = [
  sidebarPanels,
  appHeaderLeft,
  appHeaderRight,
  chatHeaderActions,
  chatComposerActions,
  statusbarItems,
  adPositionSlot,
] as const

/** 插槽实例的联合类型：保留各自的 register 签名，供外部 ABI 按 id 派发。 */
export type AnySlot = typeof SLOTS[number]

export const SLOT_CATALOG: readonly SlotDescriptor[] = SLOTS

/** id → 实例；外部 ABI 按 meta.id 查找，加载器不再硬编码具体插槽。 */
export const SLOT_BY_ID: ReadonlyMap<string, AnySlot> = new Map(
  SLOTS.map((slot): [string, AnySlot] => [slot.meta.id, slot]),
)
