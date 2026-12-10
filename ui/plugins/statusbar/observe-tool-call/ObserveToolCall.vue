<script setup lang="ts">
/**
 * 状态栏「观察工具调用」开关。
 * 开启后新出现的工具调用先展开、结束时收起，便于观察执行细节；
 * 关闭后新出现的调用直接收起。已渲染的调用行不受切换影响。
 * 插件停用后条目卸载，开关一并归零。
 */
import { onUnmounted } from 'vue'
import IconAnalysis from '~icons/icon-park-outline/analysis'
import { useObserveToolCallStore } from '@ui/stores/observe-tool-call.ts'

//states
const observe = useObserveToolCallStore()

//events
function onClick(): void {
  observe.toggle()
}

//hooks
onUnmounted(() => observe.reset())
</script>

<template>
  <button class="observe-tool-call" :class="{ on: observe.observing }" type="button"
    :aria-pressed="observe.observing" aria-label="观察工具调用" title="观察工具调用" @click="onClick">
    <IconAnalysis :size="15" />
  </button>
</template>

<style scoped lang="scss">
.observe-tool-call {
  display: grid;
  place-items: center;
  width: 2.2rem;
  height: 2.2rem;
  border-radius: 0.4rem;
  color: var(--muted);
  transition: background-color 0.15s ease, color 0.15s ease;

  &:hover {
    background: var(--accent-soft);
    color: var(--accent);
  }

  &.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
}
</style>
