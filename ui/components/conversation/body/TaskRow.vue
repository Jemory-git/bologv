<script setup lang="ts">
/**
 * 子会话任务行：父 agent 交给执行器的任务书。
 *
 * 默认收起为一行「任务」标签 + 首行预览，点击展开全文。
 * 左对齐的引用块，与主对话靠右的用户气泡明确区分——这里是任务，不是用户发言。
 */
import { computed } from 'vue'

//states
const props = defineProps<{ text: string }>()

//computed
/** 首行预览：单元格内可能换行，取首个非空行，过长由 CSS 省略。 */
const preview = computed(() => props.text.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? '')
</script>

<template>
  <details class="task">
    <summary>
      <span class="label">任务</span>
      <span class="preview">{{ preview }}</span>
    </summary>
    <p class="text">{{ text }}</p>
  </details>
</template>

<style scoped lang="scss">
.task {
  max-width: min(86%, 100rem);

  summary {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    min-width: 0;
    cursor: pointer;
    list-style: none;

    &:hover,
    &:focus-visible {
      .preview {
        color: var(--muted);
      }
    }

    &::-webkit-details-marker {
      display: none;
    }
  }

  .label {
    flex: none;
    padding: 0.15rem 0.6rem;
    border: 0.1rem solid var(--line);
    border-radius: 99.9rem;
    color: var(--dim);
    font: 1.1rem var(--mono);
  }

  .preview {
    min-width: 0;
    overflow: hidden;
    color: var(--dim);
    font-size: 1.2rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .text {
    margin: 0.6rem 0 0;
    padding: 0.8rem 1.2rem;
    background: var(--bar);
    border-radius: 0 0.6rem 0.6rem 0;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--dim);
    font-size: small;
  }
}
</style>
