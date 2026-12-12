<script setup lang="ts">
/**
 * 子会话下钻：只读模态，复用对话区的投影与轮次组件。
 *
 * 历史走 GET /api/sessions/:id/events；增量来自全局 session/event 广播按 sessionId 过滤
 * （主进程广播所有会话的事件）。运行态在 run store 里按 sessionId 键控，子会话进度天然可达；
 * 历史拉取时 restore 校正本地可能残留的旧快照。
 * 没有输入区、不能切换或重命名——子会话的生命周期由父会话的 dispatch 管理。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { getSessionEvents } from '@ui/http/sessions.ts'
import { BRIDGE_SERVICE } from '@ui/plugins/core/electron-bridge.ts'
import { useRunStore } from '@ui/stores/run.ts'
import { useService } from '@ui/use/ctx-service.ts'
import Body from '@ui/components/conversation/body/Body.vue'

import type { BridgeService } from '@ui/plugins/core/electron-bridge.ts'
import type { ChatEntry } from '@ui/types/view-model.ts'
import type { SessionEvent } from '@pkg/session'

//states
const props = defineProps<{ sessionId: string }>()

const bridge = useService<BridgeService>(BRIDGE_SERVICE)
const run = useRunStore()
const loading = ref(true)
const error = ref<string | null>(null)
/** 按 seq 去重合并：历史与实时推送可能重叠，到达顺序也不保证。 */
const eventsBySeq = ref<ReadonlyMap<number, SessionEvent>>(new Map())

//computed
const entries = computed<ChatEntry[]>(() =>
  [...eventsBySeq.value.values()].sort((a, b) => a.seq - b.seq).map((event): ChatEntry => ({ kind: 'event', event })),
)
const pending = computed(() => run.isRunning(props.sessionId))

//methods
function merge(events: readonly SessionEvent[]): void {
  const next = new Map(eventsBySeq.value)
  for (const event of events) {
    if (event.sessionId === props.sessionId) next.set(event.seq, event)
  }
  eventsBySeq.value = next
}

//hooks
// 先订阅再拉历史：拉取期间到达的实时事件直接并入，seq 去重保证不重不漏。
const off = bridge.onSessionEvent((event) => merge([event]))

onMounted(async () => {
  const [, body] = await getSessionEvents(props.sessionId)
  if (body.code !== 0) {
    error.value = `执行历史加载失败：${body.msg || 'api error'}`
  } else if (body.data !== undefined) {
    merge(body.data.events)
    run.restore(props.sessionId, body.data.running, body.data.runStatus)
  }
  loading.value = false
})

onUnmounted(off)
</script>

<template>
  <div class="drilldown">
    <p v-if="loading" class="hint">加载中…</p>
    <p v-else-if="error !== null" class="hint error">{{ error }}</p>
    <Body v-else :entries="entries" :pending="pending" :session-id="sessionId" />
  </div>
</template>

<style scoped lang="scss">
.drilldown {
  display: flex;
  flex-direction: column;
  height: 100%;

  .hint {
    margin: 2rem 0;
    color: var(--muted);
    font-size: 1.3rem;
    text-align: center;

    &.error {
      color: var(--danger, #e5484d);
    }
  }

  // 对话区默认宽度为聊天布局的 80%，模态里占满即可。
  :deep(.transcript) {
    width: 100%;
    padding: 0.4rem 0.4rem 1.2rem;
  }
}
</style>
