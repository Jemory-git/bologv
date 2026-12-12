<script setup lang="ts">
/**
 * 对话记录：唯一滚动容器，把事件行映射成用户消息、助手轮次或系统提示。
 * 分组由同目录 transcript.ts 的 projectTranscript 负责，组件只负责渲染与滚动。
 *
 * 滚动策略：内容或滚动容器尺寸变化后都做一次位置校正——
 *   - 仍在跟随底部时贴底（含输入区撑高、容器变矮导致的底部被挤出）；
 *   - 未跟随但已回到底部时恢复跟随（过程块收起等内容收缩后浏览器会把位置钳到底）。
 * 因此任务结束时「过程块收起 + 答案从块内移到块外」引起的高度骤变不会把视图留在半截。
 *
 * 关键约束：贴底是「自己写的 scrollTop」，浏览器补发的 scroll 事件必须与用户滚动区分开。
 * 该事件是异步到达的，期间内容可能又长高了（流式追加、过程块展开），
 * 若照常按距底距离判定，就会把刚贴底误读成用户上翻，跟随从此失效、底部永远差一截。
 * 因此贴底时记下实际写入的位置，scroll 事件落在这个位置上时一律忽略。
 *
 * 例外：用户点击卡片展开/收起时暂停跟随——高度变化交给浏览器锚定保持位置，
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

/** 距底部小于此值（px）视为仍停在底部。 */
const NEAR_BOTTOM = 48

//states
const props = defineProps<{ entries: readonly ChatEntry[]; pending: boolean; sessionId: string | null }>()
const scrollRef = ref<HTMLElement | null>(null)
const contentRef = ref<HTMLElement | null>(null)
const rows = computed(() => projectTranscript(props.entries, props.pending))

/** 是否跟随到底部：用户主动上翻后停止，发新消息时恢复。 */
let following = true
/** 上一次贴底实际写入的 scrollTop；用来识别并忽略自己引发的 scroll 事件。 */
let pinnedTop: number | null = null
let resizeObserver: ResizeObserver | null = null

//computed
// 计划先于首个步骤到达：此时助手轮只有一个计划块，阶段文案仍交给 TurnStatus，
// 否则「正在执行第几项」会整段空窗，用户只看到一份全是待执行的列表。
const hasActiveTurn = computed(() =>
  rows.value.some((row) => row.kind === 'assistant-turn' && row.active && row.steps.length > 0),
)

//methods
function distanceToBottom(element: HTMLElement): number {
  return element.scrollHeight - element.scrollTop - element.clientHeight
}

function scrollToEnd(): void {
  const element = scrollRef.value
  if (element === null) return
  element.scrollTop = element.scrollHeight
  // 记住实际落点（可能被钳到最大值），供 onScroll 识别这次位移来源。
  pinnedTop = element.scrollTop
}

function onScroll(): void {
  const element = scrollRef.value
  if (element === null) return
  // 自己写入的位移：忽略——事件异步到达时内容可能已经长高，按距离判定会误判成用户上翻。
  if (pinnedTop !== null && Math.abs(element.scrollTop - pinnedTop) <= 1) return
  pinnedTop = null
  following = distanceToBottom(element) < NEAR_BOTTOM
}

/**
 * 尺寸变化后校正位置：跟随时贴底；
 * 未跟随但已回到底部（内容收缩后浏览器钳位）时恢复跟随，避免停在半截。
 */
function onResize(): void {
  const element = scrollRef.value
  if (element === null) return
  if (following || distanceToBottom(element) < NEAR_BOTTOM) {
    following = true
    scrollToEnd()
  }
}

/** 用户主动开合卡片：交出滚动控制权，让浏览器把点击目标固定在原位。 */
function onRowsClick(event: MouseEvent): void {
  const target = event.target
  if (target instanceof Element && target.closest('summary') !== null) {
    following = false
    // 丢弃上一次贴底的落点：之后的位置变化都属于用户或浏览器锚定，不再算程序化位移。
    pinnedTop = null
  }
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
  const content = contentRef.value
  const scroller = scrollRef.value
  if (content === null || scroller === null) return
  // 同时观察内容与滚动容器：前者兜住图片加载、折叠展开等内容高度变化，
  // 后者兜住输入区撑高/收缩导致的容器高度变化——任一变化都重新校正滚动位置。
  resizeObserver = new ResizeObserver(onResize)
  resizeObserver.observe(content)
  resizeObserver.observe(scroller)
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
      <TurnStatus v-if="pending && !hasActiveTurn" :session-id="sessionId" />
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
