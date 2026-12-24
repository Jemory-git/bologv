/**
 * 侧边栏会话区的共享交互状态。
 *
 * 侧边栏在应用内只有一个实例，而搜索词、展开集合、会话/项目菜单与重命名态
 * 需要被 NewSessionBar、ProjectPanel、DefaultPanel 同时读写。收敛为一份模块级状态后：
 *   - 跨项目互斥（同时只开一个菜单、只编辑一项）由单一状态天然保证；
 *   - 组件之间不必层层透传十几个事件。
 *
 * store 一律在函数体内取用：模块顶层调用 useXxxStore() 会在 pinia 安装前触发。
 * 本模块只保存瞬时 UI 状态，不持有任何数据副本。
 */

import { computed, ref } from 'vue'
import { sidebarPanels } from '@ui/slots'
import { useConversationStore } from '@ui/stores/conversation.ts'
import { useProjectsStore } from '@ui/stores/projects.ts'
import { useRunStore } from '@ui/stores/run.ts'
import { useSessionsStore } from '@ui/stores/sessions.ts'
import type { BridgeService } from '@ui/plugins/core/electron-bridge.ts'
import type { SessionSummary } from '@ui/types/view-model.ts'

/** 菜单锚点：目标 id + 视口坐标。 */
export interface MenuAnchor {
  id: string
  x: number
  y: number
}

// states
/** 搜索词：NewSessionBar 的输入框写入，两个会话区块共同消费。 */
const query = ref('')
/** 被收起的普通项目。默认展开，所以记录「收起」而非「展开」，新项目无需额外初始化。 */
const collapsed = ref<Set<string>>(new Set())
const sessionMenu = ref<MenuAnchor | null>(null)
const sessionEditingId = ref<string | null>(null)
const projectMenu = ref<MenuAnchor | null>(null)
const projectEditingId = ref<string | null>(null)

// computed
const keyword = computed(() => query.value.trim().toLowerCase())
/** 插件面板激活时会话不高亮（视图已被面板接管）。 */
const panelActive = computed(() => sidebarPanels.activeId.value !== null)
const activeSessionId = computed(() => useConversationStore().currentSessionId)
/** 会话菜单目标正在运行：运行中删除会被服务端拒绝（409），因此菜单项直接禁用。 */
const sessionMenuRunning = computed(() =>
  sessionMenu.value !== null && useRunStore().isRunning(sessionMenu.value.id))
/** 项目菜单目标下有会话正在运行：级联删除与单会话删除同一限制，菜单项直接禁用。 */
const projectMenuRunning = computed(() => {
  const target = projectMenu.value
  if (target === null) return false
  const runs = useRunStore()
  return useSessionsStore().items.some((item) => item.projectId === target.id && runs.isRunning(item.id))
})

// methods
/** 搜索态强制展开，便于看到跨项目的匹配结果。 */
function isExpanded(projectId: string): boolean {
  return keyword.value !== '' || !collapsed.value.has(projectId)
}

function toggle(projectId: string): void {
  if (keyword.value !== '') return
  const next = new Set(collapsed.value)
  if (next.has(projectId)) next.delete(projectId)
  else next.add(projectId)
  collapsed.value = next
}

/** 某项目下的会话；搜索态按标题过滤。 */
function sessionsOf(projectId: string): SessionSummary[] {
  const list = useSessionsStore().items.filter((s) => s.projectId === projectId)
  const kw = keyword.value
  return kw === '' ? list : list.filter((s) => s.title.toLowerCase().includes(kw))
}

/** 选中会话 = 回到会话页：先退出插件面板，再切换会话。 */
function selectSession(id: string): void {
  sidebarPanels.select(null)
  void useSessionsStore().select(id)
}

/** 新建会话；缺省 projectId 时归入默认项目。 */
function startSession(projectId?: string): void {
  sidebarPanels.select(null)
  useSessionsStore().startNew(projectId)
}

// 会话菜单
function openSessionMenu(id: string, x: number, y: number): void {
  sessionEditingId.value = null
  projectMenu.value = null
  sessionMenu.value = sessionMenu.value?.id === id ? null : { id, x, y }
}

function closeSessionMenu(): void {
  sessionMenu.value = null
}

/** 在系统文件管理器中打开当前菜单会话的目录；菜单关闭由 SessionMenu 自身负责。 */
async function openSessionDir(bridge: BridgeService): Promise<void> {
  const target = sessionMenu.value
  if (target === null) return
  const dir = useSessionsStore().items.find((s) => s.id === target.id)?.dir
  if (dir !== undefined) await bridge.openPath(dir)
}

function startRenameSession(): void {
  if (sessionMenu.value === null) return
  sessionEditingId.value = sessionMenu.value.id
  sessionMenu.value = null
}

async function renameSession(id: string, title: string): Promise<void> {
  sessionEditingId.value = null
  await useSessionsStore().rename(id, title)
}

async function removeSession(): Promise<void> {
  const target = sessionMenu.value
  sessionMenu.value = null
  if (target !== null) await useSessionsStore().remove(target.id)
}

/** 取消会话重命名（Esc / blur）：只清编辑态，不动菜单。 */
function cancelSessionRename(): void {
  sessionEditingId.value = null
}

// 项目菜单
function openProjectMenu(id: string, x: number, y: number): void {
  sessionMenu.value = null
  projectMenu.value = projectMenu.value?.id === id ? null : { id, x, y }
}

function closeProjectMenu(): void {
  projectMenu.value = null
}

function startRenameProject(): void {
  if (projectMenu.value === null) return
  projectEditingId.value = projectMenu.value.id
  projectMenu.value = null
}

async function commitRenameProject(name: string): Promise<void> {
  const id = projectEditingId.value
  projectEditingId.value = null
  if (id !== null) await useProjectsStore().rename(id, name)
}

/** 取消项目重命名（Esc / blur）。 */
function cancelRenameProject(): void {
  projectEditingId.value = null
}

async function removeProject(): Promise<void> {
  const target = projectMenu.value
  projectMenu.value = null
  if (target === null) return
  // 其下会话随项目一并删除；有删除时刷新列表，并在当前会话被删时回退到别的会话或草稿态。
  const removed = await useProjectsStore().remove(target.id)
  if (removed.length === 0) return
  const sessions = useSessionsStore()
  await sessions.load()
  await sessions.settleActiveSession(removed)
}

export const sidebarSessions = {
  query,
  keyword,
  panelActive,
  activeSessionId,
  sessionMenu,
  sessionMenuRunning,
  sessionEditingId,
  projectMenu,
  projectMenuRunning,
  projectEditingId,
  isExpanded,
  toggle,
  sessionsOf,
  selectSession,
  startSession,
  openSessionMenu,
  closeSessionMenu,
  openSessionDir,
  startRenameSession,
  renameSession,
  removeSession,
  cancelSessionRename,
  openProjectMenu,
  closeProjectMenu,
  startRenameProject,
  commitRenameProject,
  cancelRenameProject,
  removeProject,
}
