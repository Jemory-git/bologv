<script setup lang="ts">
/**
 * 一轮工具运行过程：把本轮所有工具调用聚合为一条可折叠记录。
 * 运行中自动展开便于观察进度；本轮结束（active 变 false）自动收起，历史保持紧凑。
 * 摘要给出调用次数与汇总状态；失败标红，展开即可逐条检查。
 */
import { computed, ref, watch } from 'vue'
import type { ToolCallPair } from '@ui/types/view-model.ts'
import ToolCallCard from './ToolCallCard.vue'

//states
const props = defineProps<{ calls: readonly ToolCallPair[]; active: boolean }>()
const expanded = ref(props.active)

const failCount = computed(() => props.calls.filter((item) => item.result !== undefined && !item.result.ok).length)

const status = computed(() => {
  if (props.active) return 'running'
  return failCount.value > 0 ? 'fail' : 'ok'
})

const statusLabel = computed(() => {
  if (props.active) return '执行中'
  return failCount.value > 0 ? `${failCount.value} 失败` : '完成'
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
  <details class="tool-run" :class="status" :open="expanded" @toggle="onToggle">
    <summary>
      <span class="chevron" aria-hidden="true">›</span>
      <span class="title">调用工具</span>
      <span class="count">{{ calls.length }} 次</span>
      <span class="kind">{{ statusLabel }}</span>
    </summary>
    <div class="cards">
      <ToolCallCard v-for="item in calls" :key="item.call.callId" :pair="item" :active="active" />
    </div>
  </details>
</template>

<style scoped lang="scss">
.tool-run {
  align-self: flex-start;
  width: min(86%, 72rem);
  margin-left: 3.2rem;

  summary {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding: 0.7rem 1rem;
    cursor: pointer;
    list-style: none;
    opacity: 0.3;
    transition: opacity 120ms ease;

    &:hover,
    &:focus-visible {
      opacity: 1;
    }

    &::-webkit-details-marker {
      display: none;
    }
  }

  .title {
    color: var(--text-strong);
    font: 1.2rem var(--mono);
  }

  .count {
    color: var(--muted);
    font: 1.1rem var(--mono);
  }

  .kind {
    padding: 0 0.6rem;
    border-radius: 99.9rem;
    background: var(--panel-2);
    color: var(--muted);
    font: 1.1rem var(--mono);
  }

  &.running .kind {
    color: var(--accent);
  }

  &.ok .kind {
    color: var(--ok);
  }

  &.fail .kind {
    color: var(--fail);
  }

  .chevron {
    flex: none;
    color: var(--muted);
    transition: transform 120ms ease;
  }

  &[open] .chevron {
    transform: rotate(90deg);
  }

  .cards {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    padding: 0.8rem 1rem 1rem;
    border-top: 0.1rem solid var(--line);
  }
}
</style>
