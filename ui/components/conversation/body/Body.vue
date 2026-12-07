<script setup lang="ts">
/**
 * 对话记录：唯一滚动容器，把事件行映射成用户消息、助手轮次或系统提示。
 * 分组由同目录 transcript.ts 的 projectTranscript 负责，组件只负责渲染与滚动。
 *
 * 滚动策略：新内容到达后跟到底部，但只在用户仍停在底部时跟随；
 * 图片加载等「渲染后才撑高」的变化由 ResizeObserver 兜底，
 * 避免滚到底时图片还没加载完、加载完后停在半空。
 * 例外：用户点击卡片展开/收起时暂停跟随——高度变化由浏览器锚定保持位置，
 * 否则贴底逻辑会把刚展开的卡片顶出视野，操作目标在点击瞬间就跑了。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { projectTranscript } from './transcript.ts'
import AssistantTurn from './AssistantTurn.vue'
import Empty from './Empty.vue'
import SystemNotice from './SystemNotice.vue'
import TurnStatus from './TurnStatus.vue'
import UserMessage from './UserMessage.vue'

import type { ChatEntry } from '@ui/types/view-model.ts'

/** 距底部小于此值（px）视为仍停在底部，继续跟随。 */
const NEAR_BOTTOM = 32

//states
const props = defineProps<{ entries: readonly ChatEntry[]; pending: boolean; sessionId: string | null }>()
const scrollRef = ref<HTMLElement | null>(null)
const contentRef = ref<HTMLElement | null>(null)
const rows = computed(() => projectTranscript(props.entries, props.pending))

/** 是否跟随到底部：用户主动上翻后停止，发新消息时恢复。 */
let following = true
let resizeObserver: ResizeObserver | null = null

//computed
const hasActiveTurn = computed(() =>
  rows.value.some((row) => row.kind === 'assistant-turn' && row.active),
)

//methods
function scrollToEnd(): void {
  const element = scrollRef.value
  if (element !== null) element.scrollTop = element.scrollHeight
}

function onScroll(): void {
  const element = scrollRef.value
  if (element === null) return
  following = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM
}

/** 用户主动开合卡片：交出滚动控制权，让浏览器把点击目标固定在原位。 */
function onRowsClick(event: MouseEvent): void {
  const target = event.target
  if (target instanceof Element && target.closest('summary') !== null) following = false
}

//events
const emit = defineEmits<{ suggest: [text: string] }>()

//hooks
// 发新消息：无论此前滚到哪里，都重新跟随到底部。
watch(
  () => props.pending,
  (pending) => {
    if (pending) following = true
  },
)

watch(
  () => [props.entries, props.pending] as const,
  () => {
    if (following) void nextTick(scrollToEnd)
  },
  { immediate: true },
)

onMounted(() => {
  const element = contentRef.value
  if (element === null) return
  // 内容高度变化（图片加载、折叠展开、字体回排）后补滚，保证「跟随时」始终贴底。
  resizeObserver = new ResizeObserver(() => {
    if (following) scrollToEnd()
  })
  resizeObserver.observe(element)
})

onUnmounted(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <div ref="scrollRef" class="transcript" aria-live="polite" @scroll.passive="onScroll">
    <div ref="contentRef" class="rows" @click="onRowsClick">
      <Empty v-if="rows.length === 0" @suggest="emit('suggest', $event)" />
      <template v-for="(row, index) in rows" :key="`${sessionId ?? 'draft'}:${index}`">
        <SystemNotice v-if="row.kind === 'notice'" :text="row.text" :tone="row.tone" />
        <UserMessage v-else-if="row.kind === 'user'" :text="row.text" :references="row.references" />
        <AssistantTurn v-else :row="row" :session-id="sessionId" />
      </template>
      <TurnStatus v-if="pending && !hasActiveTurn" />
    </div>
  </div>
</template>

<style scoped lang="scss">
.transcript {
  width: 80%;
  flex: 1;
  min-height: 0;
  padding: 2.4rem 2.4rem 1.2rem;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--bar) transparent;

  .rows {
    display: flex;
    flex-direction: column;
    gap: 1.6rem;
    // 内容不足一屏时撑满，空状态才能靠 margin:auto 垂直居中。
    min-height: 100%;
  }
}
</style>
