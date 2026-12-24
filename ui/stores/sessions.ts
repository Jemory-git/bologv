/**
 * 会话列表 UI 状态与动作 —— 会话功能的自洽边界。
 *
 * 组件不直接发请求：列表加载、重命名、删除都收敛在这里；
 * 选中 / 新建委托 conversation store —— currentSessionId 是唯一选中态事实源。
 *
 * 删除语义：删掉当前会话后自动回退到列表第一个会话；
 * 没有剩余会话则进入草稿态。
 */

import { defineStore } from 'pinia'
import { ref } from 'vue'
import { deleteSession, getSessions, renameSession } from '@ui/http'
import { useConversationStore } from './conversation.ts'
import { useRunStore } from './run.ts'
import type { SessionSummary } from '@ui/types/view-model.ts'

export const useSessionsStore = defineStore('sessions', () => {
  //states
  const items = ref<SessionSummary[]>([])
  const loading = ref(false)
  /** 最近一次列表操作的错误文案；成功后清空。 */
  const error = ref<string | null>(null)

  //methods
  async function load(): Promise<void> {
    loading.value = true
    const [, body] = await getSessions()
    loading.value = false
    if (body.code !== 0) {
      error.value = `会话列表获取失败：${body.msg || 'api error'}`
      return
    }
    error.value = null
    const data = body.data ?? []
    items.value = data.map((item) => ({
      id: item.id,
      agentId: item.agentId,
      projectId: item.projectId,
      title: item.title,
      subtitle: item.lastActive > 0 ? formatActive(item.lastActive) : '',
      dir: item.dir,
    }))
    // 运行态归 run store：刷新后尚未收到任何广播时，用列表自带的快照补齐，
    // 删除入口据此禁用（否则用户点了才会撞上服务端 409）。
    const run = useRunStore()
    for (const item of data) run.restore(item.id, item.running)
  }

  async function select(id: string): Promise<void> {
    await useConversationStore().switchSession(id)
  }

  /** 新建对话 = 进入草稿态；真实会话在首条消息发送时创建，归到指定项目（缺省默认项目）。 */
  function startNew(projectId?: string): void {
    useConversationStore().startNew(projectId)
  }

  async function rename(id: string, title: string): Promise<void> {
    const [, body] = await renameSession(id, title)
    if (body.code !== 0) {
      error.value = `重命名失败：${body.msg || 'api error'}`
      return
    }
    error.value = null
    await load()
  }

  async function remove(id: string): Promise<void> {
    const [, body] = await deleteSession(id)
    if (body.code !== 0) {
      error.value = `删除失败：${body.msg || 'api error'}`
      return
    }
    error.value = null
    await load()
    await settleActiveSession([id])
  }

  /**
   * 当前会话已被删除时回退：优先切到列表首条，否则进入草稿态。
   * 草稿态（currentSessionId 为 null）与未受影响的会话都不动。
   */
  async function settleActiveSession(removedIds: string[]): Promise<void> {
    const conversation = useConversationStore()
    const current = conversation.currentSessionId
    if (current === null || !removedIds.includes(current)) return
    const next = items.value[0]
    if (next === undefined) conversation.startNew()
    else await conversation.switchSession(next.id)
  }

  return { items, loading, error, load, select, startNew, rename, remove, settleActiveSession }
})

// —— helpers ——

function formatActive(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
