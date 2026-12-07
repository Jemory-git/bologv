<script setup lang="ts">
/**
 * 工具调用行：过程块内的紧凑单行记录。
 * 默认只占一行（状态点 + 工具名），点击展开参数与结果；
 * 状态点用颜色区分执行中、成功与失败；执行中或失败时自动展开，便于观察。
 */
import { computed, ref, watch } from 'vue'
import { useToolsStore } from '@ui/stores/tools.ts'

import type { ToolCallPair } from './transcript.ts'

//states
const props = defineProps<{ pair: ToolCallPair; active: boolean }>()

const tools = useToolsStore()
const expanded = ref(props.active || failed())

//computed
/** 用户看到的短名称；原始 name 只作为 title 提示，工具已移除时回退成 name。 */
const uiName = computed(() => tools.uiNameOf(props.pair.call.name))

const status = computed(() => {
  if (props.pair.result === undefined) return 'call'
  return props.pair.result.ok ? 'ok' : 'fail'
})

const args = computed(() => JSON.stringify(props.pair.call.args, null, 2))

//methods
function failed(): boolean {
  return props.pair.result !== undefined && !props.pair.result.ok
}

function onToggle(event: Event): void {
  expanded.value = (event.target as HTMLDetailsElement).open
}

//hooks
watch(
  () => [props.active, failed()] as const,
  () => {
    expanded.value = props.active || failed()
  },
)
</script>

<template>
  <details class="tool-call" :class="status" :open="expanded" @toggle="onToggle">
    <summary>
      <span class="dot" aria-hidden="true" />
      <span class="name" :title="pair.call.name">{{ uiName }}</span>
    </summary>
    <pre v-if="args !== '{}'" class="block thin-bar">{{ args }}</pre>
    <pre v-if="pair.result !== undefined" class="block thin-bar">{{ pair.result.content }}</pre>
  </details>
</template>

<style scoped lang="scss">
.tool-call {
  summary {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding: 0.1rem 0;
    cursor: pointer;
    list-style: none;
    color: var(--dim);
    font: 1.1rem var(--mono);

    &:hover,
    &:focus-visible {
      color: var(--muted);
    }

    &::-webkit-details-marker {
      display: none;
    }
  }

  .dot {
    flex: none;
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 99.9rem;
    background: var(--ok);
  }

  &.call .dot {
    background: var(--accent);
  }

  &.fail .dot {
    background: var(--fail);
  }

  .name {
    flex: none;
    color: var(--dim);
  }

  .block {
    max-height: 16rem;
    margin: 0.4rem 0 0;
    padding: 0.5rem;
    overflow-y: auto;
    color: var(--muted);
    font: 1.1rem/1.6 var(--mono);
    white-space: pre-wrap;
    word-break: break-word;
    background-color: var(--bar);
    border-radius: 0.5rem;
  }
}
</style>
