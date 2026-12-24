<script setup lang="ts">
  /**
   * 一轮处理过程：一个可折叠大块，内部按 step 排列。
   * 运行中展开；结束即收起，失败也不自动展开。步骤之间只用间距，不画分隔线。
   * 摘要汇总步数、工具次数与整轮用时；用时由调用方算好传入，本组件只负责展示。
   */
  import { computed } from 'vue'
  import Collapsible from '@ui/components/common/Collapsible.vue'
  import ProcessStep from './ProcessStep.vue'

  import type { ProcessStep as ProcessStepData } from '../projection.ts'

  //states
  const props = defineProps<{
    steps: readonly ProcessStepData[]
    active: boolean
    sessionId: string | null
    /** 整轮用时文案（已格式化，如「12.3s」）；轮级事实，由 AssistantTurn 计算后传入。 */
    duration: string
  }>()

  //computed
  const callCount = computed(() => props.steps.reduce((sum, step) => sum + step.calls.length, 0))
</script>

<template>
  <Collapsible class="process" :open="active">
    <template #summary>
      <span class="title">处理过程</span>
      <span class="meta">{{ steps.length }} 步 · {{ callCount }} 次工具 · 用时 {{ duration }}</span>
    </template>
    <div class="steps">
      <ProcessStep v-for="item in steps" :key="item.step" :step="item" :session-id="sessionId" />
    </div>
  </Collapsible>
</template>

<style scoped lang="scss">
.process {
  :deep(summary) {
    gap: 0.8rem;
    padding: 0.4rem 0;
    color: var(--dim);

    &:hover,
    &:focus-visible {
      color: var(--muted);
    }
  }

  .title {
    font: 1.2rem var(--mono);
  }

  .meta {
    color: var(--dim);
    font: 1.1rem var(--mono);
  }

  .steps {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    padding: 0.6rem 0 0.4rem 1rem;
  }
}
</style>
