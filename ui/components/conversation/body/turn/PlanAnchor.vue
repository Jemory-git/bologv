<script setup lang="ts">
/** 对话流中的计划锚点：点击选择对应计划并固定展开右侧面板。 */
import { computed } from 'vue'
import { usePlanPanelStore } from '@ui/stores/plan-panel.ts'

import type { PlanAnchorView } from '../projection.ts'

// states
const props = defineProps<{ anchor: PlanAnchorView }>()
const panel = usePlanPanelStore()

// computed
const label = computed(() => ({
  created: '已创建计划',
  revised: '已修订计划',
  paused: '计划已暂停',
  resumed: '计划已恢复',
  aborted: '计划已中止',
})[props.anchor.kind])

// events
function open(): void {
  panel.open(props.anchor.planId)
}
</script>

<template>
  <button type="button" class="plan-anchor" :class="anchor.kind" @click="open">
    <span class="label">{{ label }}</span>
    <span v-if="anchor.text !== undefined" class="text">{{ anchor.text }}</span>
    <span class="action">查看计划</span>
  </button>
</template>

<style scoped lang="scss">
.plan-anchor {
  display: flex;
  align-items: baseline;
  gap: 0.8rem;
  align-self: flex-start;
  max-width: 100%;
  padding: 0.5rem 0.8rem;
  border: 0.1rem solid var(--line);
  border-radius: 0.6rem;
  background: transparent;
  color: var(--muted);
  font: 1.1rem var(--mono);
  text-align: left;
  cursor: pointer;

  &:hover,
  &:focus-visible {
    border-color: var(--accent-line);
    background: var(--accent-soft);
    color: var(--text);
  }

  .label,
  .action {
    flex: none;
  }

  .text {
    overflow: hidden;
    color: var(--dim);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .action {
    color: var(--accent);
  }

  &.paused .label {
    color: var(--warn);
  }

  &.aborted .label {
    color: var(--fail);
  }
}
</style>
