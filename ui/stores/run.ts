/**
 * 运行态：每个会话「此刻在做什么」的瞬时快照。
 *
 * 与 chat store 分开——那边是对话内容（历史事件，持久），这里只在本轮运行期间存在。
 * 收到的是全量快照而非增量，直接覆盖：广播可能丢、可能重放，覆盖天然幂等；
 * 增量合并会让界面卡在某个中间态（丢了解压结束那条就永远显示「正在解压」）。
 */

import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { RunStatus } from '@pkg/loop'

export const useRunStore = defineStore('run', () => {
  //states
  /** sessionId → 最新快照；null 表示「在跑但尚未收到首个快照」。条目存在即代表运行中。 */
  const statuses = ref<ReadonlyMap<string, RunStatus | null>>(new Map())

  //methods
  /** 接收一次快照；idle 表示本轮已收尾，直接摘除。 */
  function apply(status: RunStatus): void {
    console.log(status);

    const next = new Map(statuses.value)
    if (status.phase === 'idle') next.delete(status.sessionId)
    else next.set(status.sessionId, status)
    statuses.value = next
  }

  /**
   * 历史拉取时恢复运行态（刷新 / 切换会话）。
   * 服务端说没在跑就摘除——本地可能还留着刷新前的旧快照；
   * 在跑但没给快照时保留已有快照，避免把刚收到的实时状态冲掉。
   */
  function restore(sessionId: string, running: boolean, status?: RunStatus): void {
    const next = new Map(statuses.value)
    if (!running) next.delete(sessionId)
    else next.set(sessionId, status ?? next.get(sessionId) ?? null)
    statuses.value = next
  }

  /** 该会话是否有一轮在跑；ChatView 据此合成 pending（刷新后本地发送锁已丢）。 */
  function isRunning(sessionId: string | null): boolean {
    return sessionId !== null && statuses.value.has(sessionId)
  }

  /** 该会话当前的运行态；在跑但尚未收到快照时为 undefined。 */
  function statusOf(sessionId: string | null): RunStatus | undefined {
    return sessionId === null ? undefined : statuses.value.get(sessionId) ?? undefined
  }

  //expose
  return {
    statuses,
    apply,
    restore,
    isRunning,
    statusOf,
  }
})
