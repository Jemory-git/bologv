<script setup lang="ts">
/**
 * 对话记录：把事件行映射成用户消息、助手轮次或系统提示。
 * 分组由同目录 projection.ts 的 projectTranscript 负责，组件只负责渲染。
 *
 * 滚动交给浏览器默认行为：容器 overflow-y:auto，用户自行滚动，不做位置或高度干预。
 */
import { computed, useTemplateRef, watch, nextTick } from 'vue'
import { projectTranscript } from './projection.ts'
import Empty from './Empty.vue'
import TranscriptRows from './row/TranscriptRows.vue'
import TurnStatus from './TurnStatus.vue'

import type { ConversationEntry } from '@ui/types/view-model.ts'

//states
const props = defineProps<{ entries: readonly ConversationEntry[]; busy: boolean; sessionId: string | null }>()
const transcriptEl = useTemplateRef('transcript')

//computed
const rows = computed(() => projectTranscript(props.entries, props.busy))

//events
const emit = defineEmits<{ suggest: [text: string] }>()

// hooks
watch(rows, () => {
  nextTick(() => {
    transcriptEl.value?.scrollTo({
      top: transcriptEl.value.scrollHeight,
      behavior: 'smooth'
    })
  })
})
</script>

<template>
  <div class="transcript" aria-live="polite" ref="transcript">
    <div class="rows">
      <Empty v-if="rows.length === 0" @suggest="emit('suggest', $event)" />
      <TranscriptRows :rows="rows" :session-id="sessionId" who="BLG" />
      <!-- 运行期始终显示实时状态：过程块只列已完成的步骤，不承载「正在读取/下载…」这类瞬时动作，
           若在出现步骤后隐藏状态行，整轮运行期间就再也看不到当前在做什么。 -->
      <TurnStatus v-if="busy" :session-id="sessionId" />
    </div>
  </div>
</template>

<style scoped lang="scss">
.transcript {
  width: 80%;
  flex: 1;
  min-height: 0;
  padding: 2.4rem 2.4rem 10rem;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--bar) transparent;

  .rows {
    display: flex;
    flex-direction: column;
    gap: 1.6rem;
  }
}
</style>
