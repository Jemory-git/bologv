/**
 * 会话记录投影内核：按 sessionId 拉取历史 + 订阅实时事件，seq 去重合并后交给 Body。
 *
 * 模态（SessionDrilldown）与主记录内嵌块（ChildSessionBlock）共用同一份保证：
 *   1. 先订阅再拉历史——拉取期间到达的实时事件直接并入；
 *   2. 按 seq 去重——历史与实时可能重叠、到达顺序也不保证，Map 合并不重不漏；
 *   3. 运行态不在这里订阅，直接读 run store（全局快照已按 sessionId 收齐）。
 *
 * 子会话的事件同样走全局 session/event 广播，只需按 sessionId 过滤，不经过 chat store
 * （chat store 只收当前会话，会把子会话事件丢掉）。
 */

import { computed, onMounted, onUnmounted, ref } from 'vue'
import { getSessionEvents } from '@ui/http/sessions.ts'
import { BRIDGE_SERVICE } from '@ui/plugins/core/electron-bridge.ts'
import { useRunStore } from '@ui/stores/run.ts'
import { useService } from '@ui/use/ctx-service.ts'

import type { BridgeService } from '@ui/plugins/core/electron-bridge.ts'
import type { ChatEntry } from '@ui/types/view-model.ts'
import type { SessionEvent } from '@pkg/session'

export function useSessionTranscript(sessionId: string) {
  //states
  const bridge = useService<BridgeService>(BRIDGE_SERVICE)
  const run = useRunStore()
  const loading = ref(true)
  const error = ref<string | null>(null)
  const agentId = ref<string | null>(null)
  const eventsBySeq = ref<ReadonlyMap<number, SessionEvent>>(new Map())

  //computed
  const entries = computed<ChatEntry[]>(() =>
    [...eventsBySeq.value.values()]
      .sort((a, b) => a.seq - b.seq)
      .map((event): ChatEntry => ({ kind: 'event', event })),
  )
  const pending = computed(() => run.isRunning(sessionId))

  //methods
  function merge(events: readonly SessionEvent[]): void {
    const next = new Map(eventsBySeq.value)
    for (const event of events) {
      if (event.sessionId === sessionId) next.set(event.seq, event)
    }
    eventsBySeq.value = next
  }

  //hooks
  // 先订阅再拉历史：拉取期间到达的实时事件直接并入，seq 去重保证不重不漏。
  const off = bridge.onSessionEvent((event) => merge([event]))

  onMounted(async () => {
    const [, body] = await getSessionEvents(sessionId)
    if (body.code !== 0) {
      error.value = `执行历史加载失败：${body.msg || 'api error'}`
    } else if (body.data !== undefined) {
      merge(body.data.events)
      agentId.value = body.data.agentId ?? null
      run.restore(sessionId, body.data.running, body.data.runStatus)
    }
    loading.value = false
  })

  onUnmounted(off)

  return { entries, pending, loading, error, agentId }
}
