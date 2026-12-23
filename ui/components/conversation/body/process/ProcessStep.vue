<script setup lang="ts">
/**
 * 单步过程：思考 → 调用前说明 → 工具调用。
 * 没有分隔线，靠缩进与间距区分。
 */
import ReasoningRow from './ReasoningRow.vue'
import ToolCallRow from './ToolCallRow.vue'
import ChildSessionBlock from './ChildSessionBlock.vue'
import MarkdownText from '../text/MarkdownText.vue'

import type { ProcessStep } from '../projection.ts'

//states
defineProps<{ step: ProcessStep; sessionId: string | null }>()
</script>

<template>
  <section class="step">
    <ReasoningRow v-if="step.reasoning !== undefined" :session-id="sessionId" :seq="step.reasoning.seq" />
    <MarkdownText v-if="step.text !== undefined && step.text !== ''" class="say" :text="step.text" />
    <div v-if="step.calls.length > 0" class="calls">
      <template v-for="pair in step.calls" :key="pair.call.callId">
        <ChildSessionBlock v-if="pair.childSessionId !== undefined" :pair="pair" />
        <ToolCallRow v-else :pair="pair" />
      </template>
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
  /* 过程说明比最终答复弱一档：强调仍由 strong 等标签自己拉开。 */
  --markdown-text: var(--text);
}

.calls {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
</style>
