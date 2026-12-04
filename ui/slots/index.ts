/**
 * 插槽统一出口 —— re-export 所有公开 API。
 *
 * 术语：插槽（slot）= 注册点，本目录定义的实例；
 *       插口（socket）= 界面上的渲染位置，见 ui/components/sockets。
 * 一个插槽可以有多个插口：如 sidebar.panels 的 entry 侧与 view 侧。
 *
 * 使用方式：插件/组件直接从子模块 import 具体实例，
 * 不经过 Registry 间接派发。见各子文件注释。
 *
 *   import { sidebarPanels } from '@ui/slots'
 *   import { appHeaderLeft, appHeaderRight } from '@ui/slots'
 */

// 类型 + 基类
export type {
  PairEntry,
  PairEntryControl,
  SlotAccess,
  SlotDescriptor,
  SlotEntry,
  SlotKind,
  SlotMeta,
  SlotMetaInput,
} from './types.ts'
export { ListSlot, PairSlot, SingleSlot, SlotBase } from './slots.ts'

// 插槽清单与派发表（插件页展示 + 外部 ABI 派发）
export { SLOT_BY_ID, SLOT_CATALOG } from './catalog.ts'
export type { AnySlot } from './catalog.ts'

// single 插槽实例
export { adPositionSlot } from './single/ad-position.ts'

// List 插槽实例
export { appHeaderLeft, appHeaderRight } from './list/app-header.ts'
export { chatHeaderActions } from './list/chat-header-actions.ts'
export type { ChatHeaderActionsProps } from './list/chat-header-actions.ts'
export { chatComposerActions } from './list/chat-composer-actions.ts'
export type { ChatComposerActionsProps } from './list/chat-composer-actions.ts'
export { statusbarItems } from './list/statusbar-items.ts'

// Pair 插槽实例
export { sidebarPanels } from './pair/sidebar-panels.ts'
export type { SidebarPanelEntryProps, SidebarPanelViewProps } from './pair/sidebar-panels.ts'
