<script setup lang="ts">
/**
 * 一轮助手输出：姓名只出现一次，随后是过程块、最终答案与产出。
 * 中止原因存在事件里供排查，界面暂不展示。
 */
import Artifacts from './Artifacts.vue'
import MessageText from './MessageText.vue'
import PlanBlock from './PlanBlock.vue'
import ProcessBlock from './ProcessBlock.vue'

import type { TranscriptRow } from './projection.ts'

type AssistantTurnRow = Extract<TranscriptRow, { kind: 'assistant-turn' }>

//states
defineProps<{ row: AssistantTurnRow; sessionId: string | null; who?: string }>()
</script>

<template>
  <article class="assistant-turn">
    <div class="who" v-if="who">{{ who }}</div>
    <div class="content">
      <PlanBlock v-if="row.plan !== undefined" :plan="row.plan" :active="row.active" :session-id="sessionId" />
      <ProcessBlock v-if="row.steps.length > 0" :steps="row.steps" :active="row.active" :session-id="sessionId" />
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
