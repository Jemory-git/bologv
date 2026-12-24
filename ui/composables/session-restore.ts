/**
 * 会话启动恢复：实时事件缓冲 → 拉取会话列表 → 选中最近会话 → 回灌缓冲。
 *
 * 这段顺序不能拆散：
 *   1. setup 阶段先订阅实时事件，恢复期间到达的事件进入缓冲；
 *   2. 挂载后拉会话列表，选中最近会话（无历史则进入草稿态）；
 *   3. 恢复完成后再把缓冲事件交回 store，由它按会话归属分派。
 *
 * 由 App.vue（组合根）整体调用一次，不散落到侧栏或对话组件。
 * Electron 启动信息不在这里拉取：那是 electronBridge 装配时的自有职责。
 */

import { onMounted, onUnmounted } from 'vue'
import { BRIDGE_SERVICE } from '@ui/plugins/core/electron-bridge.ts'
import { useApprovalStore } from '@ui/stores/approval.ts'
import { useConversationStore } from '@ui/stores/conversation.ts'
import { useRunStore } from '@ui/stores/run.ts'
import { useSandboxStore } from '@ui/stores/sandbox.ts'
import { useSessionsStore } from '@ui/stores/sessions.ts'
import { useService } from './ctx-service.ts'
import type { BridgeService } from '@ui/plugins/core/electron-bridge.ts'
import type { SessionEvent } from '@pkg/session'

export function useSessionRestore(): void {
  //states
  const bridge = useService<BridgeService>(BRIDGE_SERVICE)
  const conversation = useConversationStore()
  const sessions = useSessionsStore()
  const run = useRunStore()
  const sandbox = useSandboxStore()
  const approvals = useApprovalStore()

  const buffered: SessionEvent[] = [] // 如果有对话在跑，重载页面可能会丢事件，需要接住
  let restoring = true

  //hooks
  const off = bridge.onSessionEvent((event) => {
    if (restoring) buffered.push(event)
    else conversation.appendEvent(event)
  })

  // 运行态是快照，无需缓冲：任何时刻到达都直接覆盖，晚到的快照本身就是更新的事实。
  const offRun = bridge.onRunStatus((status) => run.apply(status))

  // 保护状态同理是快照：降级/切档事件随时到达都直接覆盖，徽标据此警示。
  const offSandbox = bridge.onSandboxStatus((status) => sandbox.apply(status))

  // 审批挂起清单同为全量快照：先订阅再拉取，期间到达的推送由代数保护不被旧 GET 覆盖。
  const offApproval = bridge.onApprovalPending((requests) => approvals.apply(requests))

  // 重载/刷新会丢初始化完成时的推送：窗口重获焦点且快照仍停在初始态时重拉兜底。
  const refetchSandbox = (): void => {
    if (document.visibilityState !== 'visible') return
    const s = sandbox.status
    // reason 有值＝失败态（不会自行恢复，重拉无意义）；只兜底真正的待启动态。
    if (s === null || s.level === 'initializing' || (s.level === 'degraded' && !s.initialized && s.reason === undefined)) void sandbox.load()
  }
  window.addEventListener('focus', refetchSandbox)

  onUnmounted(off)
  onUnmounted(offRun)
  onUnmounted(offSandbox)
  onUnmounted(offApproval)
  onUnmounted(() => window.removeEventListener('focus', refetchSandbox))

  onMounted(async () => {
    // 沙箱设置与状态初始化不阻塞会话恢复：失败只影响徽标/设置页，就近展示。
    void sandbox.load()
    // 刷新后恢复挂起清单（内联审批卡据此判活）；失败不影响会话恢复。
    void approvals.load()
    try {
      await sessions.load()
      const initialId = sessions.items[0]?.id ?? null
      if (initialId === null) conversation.startNew()
      else await sessions.select(initialId)
    } catch (error) {
      conversation.appendError(`启动失败：${String(error)}`)
    } finally {
      restoring = false
      for (const event of buffered) conversation.appendEvent(event)
    }
  })
}
