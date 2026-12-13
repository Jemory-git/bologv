<script setup lang="ts">
/**
 * 一轮处理过程：一个可折叠大块，内部按 step 排列。
 * 运行中展开；结束即收起，失败也不自动展开。步骤之间只用间距，不画分隔线。
 */
import { computed, ref, watch } from 'vue'
import ProcessStep from './ProcessStep.vue'
import { useRunStore } from '@ui/stores/run.ts'
import { runStatusLabel } from './run-status-label.ts'

import type { ProcessStep as ProcessStepData } from './transcript.ts'

//states
const props = defineProps<{
  steps: readonly ProcessStepData[]
  active: boolean
  sessionId: string | null
}>()

const run = useRunStore()
const expanded = ref(props.active)

//computed
const callCount = computed(() => props.steps.reduce((sum, step) => sum + step.calls.length, 0))

const failCount = computed(() =>
  props.steps.reduce(
    (sum, step) => sum + step.calls.filter((pair) => pair.result !== undefined && !pair.result.ok).length,
    0,
  ),
)

const statusLabel = computed(() => {
  // 运行中优先显示精细状态（正在下载 22.5 / 90 MB）；没有快照时退回旧文案。
  if (props.active) return runStatusLabel(run.statusOf(props.sessionId)) ?? '处理中'
  return failCount.value > 0 ? `${failCount.value} 失败` : ''
})

const status = computed(() => {
  if (props.active) return 'running'
  return failCount.value > 0 ? 'fail' : 'ok'
})

//methods
function onToggle(event: Event): void {
  expanded.value = (event.target as HTMLDetailsElement).open
}

//hooks
watch(() => props.active, (active) => {
  expanded.value = active
})
</script>

<template>
  <details class="process" :class="[status, { open: expanded }]" :open="expanded" @toggle="onToggle">
    <summary>
      <span class="chev" aria-hidden="true">›</span>
      <span class="title">处理过程</span>
      <span class="meta">{{ steps.length }} 步 · {{ callCount }} 次工具</span>
    </summary>
    <div class="steps">
      <ProcessStep v-for="item in steps" :key="item.step" :step="item" :session-id="sessionId" />
    </div>
    <span v-if="statusLabel !== ''" class="state">{{ statusLabel }}</span>
  </details>
</template>

<style scoped lang="scss">
.process {
  summary {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding: 0.4rem 0;
    cursor: pointer;
    list-style: none;
    color: var(--dim);

    &:hover,
    &:focus-visible {
      color: var(--muted);
    }

    &::-webkit-details-marker {
      display: none;
    }
  }

  .title {
    font: 1.2rem var(--mono);
  }

  .meta {
    color: var(--dim);
    font: 1.1rem var(--mono);
  }

  .state {
    display: block;
    padding: 0.6rem 0 0 0.4rem;
    color: var(--dim);
    font: 1.1rem var(--mono);
  }

  &.running>.state {
    color: var(--accent);
  }

  &.fail>.state {
    color: var(--fail);
  }

  .chev {
    flex: none;
    transition: transform 120ms ease;
  }

  // 用直接子 summary 限定：子会话里会嵌套 ProcessBlock，后代选择器会误伤内层 chev。
  &.open>summary .chev {
    transform: rotate(90deg);
  }

  .steps {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    padding: 0.6rem 0 0.4rem 1rem;
  }
}
</style>
