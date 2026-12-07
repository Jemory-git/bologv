<script setup lang="ts">
/**
 * 单步过程：思考 → 调用前说明 → 工具调用。
 * 没有分隔线，靠缩进与间距区分；序号只在左侧占一条窄列。
 */
import { computed } from 'vue'
import ReasoningRow from './ReasoningRow.vue'
import ToolCallRow from './ToolCallRow.vue'

import type { ProcessStep } from './transcript.ts'

//states
const props = defineProps<{ step: ProcessStep; active: boolean; sessionId: string | null }>()

//computed
const index = computed(() => String(props.step.step).padStart(2, '0'))
</script>

<template>
  <section class="step">
    <span class="idx">{{ index }}</span>
    <div class="step-body">
      <ReasoningRow v-if="step.reasoning !== undefined" :session-id="sessionId" :seq="step.reasoning.seq"
        :chars="step.reasoning.chars" :preview="step.reasoning.preview" />
      <p v-if="step.text !== undefined && step.text !== ''" class="say">{{ step.text }}</p>
      <div v-if="step.calls.length > 0" class="calls">
        <ToolCallRow v-for="pair in step.calls" :key="pair.call.callId" :pair="pair" :active="active" />
      </div>
    </div>
  </section>
</template>

<style scoped lang="scss">
.step {
  display: grid;
  grid-template-columns: 2.4rem 1fr;
  gap: 0.8rem;
  align-items: start;
}

.idx {
  padding-top: 0.2rem;
  color: var(--muted);
  font: 1.1rem var(--mono);
  opacity: 0.6;
}

.step-body {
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
