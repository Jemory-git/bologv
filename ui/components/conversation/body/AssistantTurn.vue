<script setup lang="ts">
/**
 * 一轮助手输出：姓名只出现一次，随后是过程块、最终答案与产出。
 * 中止原因存在事件里供排查，界面暂不展示。
 * 运行总时长取本轮首末事件时间戳；本轮仍在运行时按当前时钟实时续算。
 */
import { computed, onUnmounted, ref, watch } from 'vue'
import Artifacts from './Artifacts.vue'
import MessageText from './MessageText.vue'
import PlanBlock from './PlanBlock.vue'
import ProcessBlock from './ProcessBlock.vue'
import { formatDuration } from './duration.ts'

import type { TranscriptRow } from './projection.ts'

type AssistantTurnRow = Extract<TranscriptRow, { kind: 'assistant-turn' }>

// states
const props = defineProps<{ row: AssistantTurnRow; sessionId: string | null; who?: string }>()
/** 实时时钟：运行中的轮次据此续算已用时长；结束后不再跳动。 */
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | undefined

// computed
/** 运行总时长：已结束用末事件时间戳，运行中跟随当前时钟。服务器与界面同机同时钟。 */
const durationLabel = computed(() => {
  const end = props.row.active ? now.value : props.row.endedAt
  return formatDuration(end - props.row.startedAt)
})

// hooks
/** 仅运行中的轮次开秒表；结束时停表，避免空转与残留定时器。 */
watch(
  () => props.row.active,
  (active) => {
    if (ticker !== undefined) {
      clearInterval(ticker)
      ticker = undefined
    }
    if (!active) return
    now.value = Date.now()
    ticker = setInterval(() => {
      now.value = Date.now()
    }, 1000)
  },
  { immediate: true },
)

onUnmounted(() => {
  if (ticker !== undefined) clearInterval(ticker)
})
</script>

<template>
  <article class="assistant-turn">
    <div class="who" v-if="who">{{ who }}</div>
    <div class="content">
      <PlanBlock v-if="row.plan !== undefined" :plan="row.plan" :active="row.active" :session-id="sessionId" />
      <ProcessBlock
        v-if="row.steps.length > 0"
        :steps="row.steps"
        :active="row.active"
        :session-id="sessionId"
        :duration="durationLabel"
      />
      <MessageText v-if="row.answer !== undefined && row.answer !== ''" :text="row.answer" />
      <Artifacts v-if="row.artifacts.length > 0" :files="row.artifacts" />
    </div>
  </article>
</template>

<style scoped lang="scss">
.assistant-turn {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  align-self: flex-start;
  width: min(86%, 100rem);
}

.who {
  color: var(--muted);
  font: 1.1rem var(--mono);
}

.content {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  min-width: 0;
}
</style>
