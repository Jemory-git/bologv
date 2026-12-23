<script setup lang="ts">
/**
 * 助手答案：本轮最终回复的正文。
 * 姓名由外层 AssistantTurn 统一展示，这里只负责正文气泡。
 */
import MarkdownText from './MarkdownText.vue'

defineProps<{ text: string }>()
</script>

<template>
  <div class="answer">
    <MarkdownText :text="text" />
  </div>
</template>

<style scoped lang="scss">
.answer {
  max-width: min(100%, 100rem);
  border-top: 0.1rem solid var(--line);
  padding-top: 1rem;
}
</style>
