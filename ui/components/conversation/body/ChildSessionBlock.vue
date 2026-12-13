<script setup lang="ts">
/**
 * 子会话内嵌块：委托类工具（如 dispatch_agent）在过程块里的子会话入口。
 *
 * 默认折叠，只占一行；首次展开才挂载 ChildSessionTranscript（懒加载：拉历史 + 接实时流），
 * 之后折叠也保留挂载，避免反复重拉历史。右上角另设入口跳转只读模态专注查看。
 *
 * 折叠态不显示结果摘要——结论已在父轮次的正文里，这里只表达「有一次子会话运行」。
 */
import { computed, ref } from 'vue'
import { useAgentsStore } from '@ui/stores/agents.ts'
import { useDrilldownStore } from '@ui/stores/drilldown.ts'
import { useRunStore } from '@ui/stores/run.ts'
import ChildSessionTranscript from './ChildSessionTranscript.vue'

import type { ToolCallPair } from './transcript.ts'

//states
const props = defineProps<{ pair: ToolCallPair }>()

const agents = useAgentsStore()
const drilldown = useDrilldownStore()
const run = useRunStore()
/** 首次展开后置真：内容区从此刻起保持挂载，折叠不卸载。 */
const opened = ref(false)

//computed
const sessionId = computed(() => props.pair.childSessionId)

/** 执行器 id 随 result 一起回灌；未回灌时缺省。 */
const agentId = computed(() => {
  const value = props.pair.result?.data?.['agentId']
  return typeof value === 'string' && value !== '' ? value : null
})

const label = computed(() => `${agentId.value !== null ? agents.nameOf(agentId.value) : '执行器'} 运行过程`)

const running = computed(() => run.isRunning(sessionId.value ?? null))

const status = computed(() => {
  if (running.value) return 'running'
  return props.pair.result?.ok === false ? 'fail' : 'ok'
})

//methods
function onToggle(event: Event): void {
  if ((event.target as HTMLDetailsElement).open) opened.value = true
}

function openModal(): void {
  if (sessionId.value !== undefined) drilldown.open(sessionId.value)
}
</script>

<template>
  <details class="child-session" :class="status" @toggle="onToggle">
    <summary>
      <span class="dot" aria-hidden="true" />
      <span class="title">{{ label }}</span>
      <button type="button" class="open" @click.stop.prevent="openModal">在窗口中打开</button>
    </summary>
    <div v-if="opened && sessionId !== undefined" class="content">
      <ChildSessionTranscript :session-id="sessionId" />
    </div>
  </details>
</template>

<style scoped lang="scss">
.child-session {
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

  &.running .dot {
    background: var(--accent);
  }

  &.fail .dot {
    background: var(--fail);
  }

  .title {
    flex: none;
    color: var(--dim);
  }

  .open {
    flex: none;
    padding: 0 0.4rem;
    border: none;
    background: transparent;
    color: var(--accent);
    font: 1rem var(--mono);
    cursor: pointer;

    &:hover {
      text-decoration: underline;
    }
  }

  .content {
    margin: 0.4rem 0 0;
    padding: 0.4rem 0 0.4rem 0.8rem;
    max-height: 80rem;
    overflow-y: auto;
  }
}
</style>
