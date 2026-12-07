<script setup lang="ts">
/**
 * 一轮助手输出：姓名只出现一次，随后是过程块、最终答案、产出与中止通知。
 */
import Artifacts from './Artifacts.vue'
import MessageText from './MessageText.vue'
import ProcessBlock from './ProcessBlock.vue'
import SystemNotice from './SystemNotice.vue'

import type { TranscriptRow } from './transcript.ts'

type AssistantTurnRow = Extract<TranscriptRow, { kind: 'assistant-turn' }>

//states
defineProps<{ row: AssistantTurnRow; sessionId: string | null }>()
</script>

<template>
  <article class="assistant-turn">
    <div class="who">BLG</div>
    <div class="content">
      <ProcessBlock v-if="row.steps.length > 0" :steps="row.steps" :active="row.active"
        :aborted="row.aborted !== undefined" :session-id="sessionId" />
      <MessageText v-if="row.answer !== undefined && row.answer !== ''" :text="row.answer" />
      <Artifacts v-if="row.artifacts.length > 0" :files="row.artifacts" />
      <SystemNotice v-if="row.aborted !== undefined" :text="row.aborted" tone="notice" />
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
