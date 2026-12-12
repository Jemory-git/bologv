/**
 * agent 目录 UI 状态：全局只拉一次，供选择器、会话标签、Agents 弹窗、skill 归属共用。
 *
 * items 是全目录（含 executor）；选择器只消费 conversations。
 * 只读视图，不含选择态——「本会话用谁」属于 chat store 的会话状态。
 */

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getAgents } from '@ui/http'
import type { AgentInfo } from '../../shared/contracts/dto.ts'

export const useAgentsStore = defineStore('agents', () => {
  //states
  const items = ref<AgentInfo[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  //computed
  /** 对话 agent：选择器与新建会话的可选范围；executor 只能被 dispatch。 */
  const conversations = computed<AgentInfo[]>(() => items.value.filter((agent) => agent.role === 'conversation'))
  /** 首个对话 agent 即默认；新建会话未选择时使用。 */
  const defaultAgent = computed<AgentInfo | null>(() => conversations.value[0] ?? null)

  //methods
  async function load(): Promise<void> {
    loading.value = true
    const [, body] = await getAgents()
    loading.value = false
    if (body.code !== 0) {
      error.value = `agent 列表获取失败：${body.msg || 'api error'}`
      return
    }
    error.value = null
    items.value = body.data ?? []
  }

  function get(id: string): AgentInfo | null {
    return items.value.find((agent) => agent.id === id) ?? null
  }

  /** 展示名；目录未就绪或未知 id 时回退 id，避免列表出现空白。 */
  function nameOf(id: string): string {
    return get(id)?.name ?? id
  }

  return { items, conversations, loading, error, defaultAgent, load, get, nameOf }
})
