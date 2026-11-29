<script setup lang="ts">
/**
 * 工具卡片：一次调用与其结果共用一条可折叠记录。
 * 运行组的执行期自动展开，便于看参数与进度；模型消息回来、运行组收起时一并收起。
 * 失败结果保持展开，便于逐条检查；用户手动开合后不再被覆盖，直到状态再次变化。
 */
import { computed, ref, watch } from 'vue'
import { useToolsStore } from '@ui/stores/tools.ts'
import type { ToolCallPair } from '@ui/types/view-model.ts'

//states
const props = defineProps<{ pair: ToolCallPair; active: boolean }>()

const tools = useToolsStore()

/** 用户看到的短名称；原始 name 只作为 title 提示，工具已移除时回退成 name。 */
const uiName = computed(() => tools.uiNameOf(props.pair.call.name))

const status = computed(() => {
  if (props.pair.result === undefined) return 'call'
  return props.pair.result.ok ? 'ok' : 'fail'
})

const label = computed(() => {
  if (props.pair.result === undefined) return '调用中'
  return props.pair.result.ok ? '成功' : '失败'
})

const args = computed(() => JSON.stringify(props.pair.call.args, null, 2))

const failed = computed(() => props.pair.result !== undefined && !props.pair.result.ok)
const expanded = ref(props.active || failed.value)

//methods
function onToggle(event: Event): void {
  expanded.value = (event.target as HTMLDetailsElement).open
}

//hooks
watch(
  () => [props.active, failed.value] as const,
  () => {
    expanded.value = props.active || failed.value
  },
)
</script>

<template>
  <details class="tool-card" :class="status" :open="expanded" @toggle="onToggle">
    <summary>
      <span class="chevron" aria-hidden="true">›</span>
      <span class="name" :title="pair.call.name">{{ uiName }}</span>
      <span class="kind">{{ label }}</span>
    </summary>
    <pre class="thin-bar">{{ args }}</pre>
    <pre class="thin-bar">{{ pair.result?.content ?? '运行中..' }}</pre>
  </details>
</template>

<style scoped lang="scss">
.tool-card {
  overflow: hidden;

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

  .name {
    color: var(--text-strong);
    font: 1.2rem var(--mono);
  }

  .kind {
    padding: 0 0.6rem;
    border-radius: 99.9rem;
    background: var(--panel-2);
    color: var(--muted);
    font: 1.1rem var(--mono);
  }

  &.call .kind {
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

  pre {
    max-height: 22rem;
    margin: 0;
    padding: 0.8rem 1rem 1rem;
    overflow: auto;
    border-top: 0.1rem solid var(--line);
    color: var(--muted);
    font: 1.1rem/1.55 var(--mono);
    white-space: pre-wrap;
    word-break: break-word;
  }
}
</style>
