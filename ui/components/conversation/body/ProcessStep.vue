<script setup lang="ts">
/**
 * 单步过程：思考 → 调用前说明 → 工具调用。
 * 没有分隔线，靠缩进与间距区分。
 */
import ReasoningRow from './ReasoningRow.vue'
import ToolCallRow from './ToolCallRow.vue'

import type { ProcessStep } from './transcript.ts'

//states
const props = defineProps<{ step: ProcessStep; active: boolean; sessionId: string | null }>()
</script>

<template>
  <section class="step">
    <ReasoningRow v-if="step.reasoning !== undefined" :session-id="sessionId" :seq="step.reasoning.seq" />
    <p v-if="step.text !== undefined && step.text !== ''" class="say">{{ step.text }}</p>
    <div v-if="step.calls.length > 0" class="calls">
      <ToolCallRow v-for="pair in step.calls" :key="pair.call.callId" :pair="pair" :active="active" />
    </div>
  </section>
</template>

<style scoped lang="scss">
.step {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  min-width: 0;
}

.say {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text);
}

.calls {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
</style>
