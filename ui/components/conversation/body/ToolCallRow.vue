<script setup lang="ts">
/**
 * 工具调用行：过程块内的紧凑单行记录。
 * 默认只占一行（状态点 + 工具名），点击展开参数与结果；
 * 状态点用颜色区分执行中、成功与失败。
 * 出现时的默认展开态由「观察工具调用」开关决定：开启则新行先展开、拿到结果即收起；
 * 关闭则新行默认收起。切换开关只影响此后出现的调用行，不回填已渲染的存量行。
 */
import { computed, ref, watch } from 'vue'
import Collapsible from './Collapsible.vue'
import { useObserveToolCallStore } from '@ui/stores/observe-tool-call.ts'
import { useToolsStore } from '@ui/stores/tools.ts'

import type { ToolCallPair } from './projection.ts'

//states
const props = defineProps<{ pair: ToolCallPair }>()

const tools = useToolsStore()
const observe = useObserveToolCallStore()
/** 只看出现那一刻的模式：之后切换开关不改写本行。 */
const expanded = ref(observe.observing)

//computed
/** 用户看到的短名称；原始 name 只作为 title 提示，工具已移除时回退成 name。 */
const uiName = computed(() => tools.uiNameOf(props.pair.call.name))

const status = computed(() => {
  if (props.pair.result === undefined) return 'call'
  return props.pair.result.ok ? 'ok' : 'fail'
})

const args = computed(() => JSON.stringify(props.pair.call.args, null, 2))

//hooks
/** 拿到结果即收起自己：开关只决定新行出现时是否先展开。 */
watch(
  () => props.pair.result,
  (result) => {
    if (result !== undefined) expanded.value = false
  },
)
</script>

<template>
  <Collapsible class="tool-call" :class="status" v-model:open="expanded" :chevron="false">
    <template #summary>
      <span class="dot" aria-hidden="true" />
      <span class="name" :title="pair.call.name">{{ uiName }}</span>
    </template>
    <pre v-if="args !== '{}'" class="block thin-bar">{{ args }}</pre>
    <pre v-if="pair.result !== undefined" class="block thin-bar">{{ pair.result.content }}</pre>
  </Collapsible>
</template>

<style scoped lang="scss">
.tool-call {
  :deep(summary) {
    gap: 0.8rem;
    padding: 0.1rem 0;
    color: var(--dim);
    font: 1.1rem var(--mono);

    &:hover,
    &:focus-visible {
      color: var(--muted);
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

  &:hover .name {
    color: var(--text);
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
