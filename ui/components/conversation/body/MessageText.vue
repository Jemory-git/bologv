<script setup lang="ts">
/**
 * 助手答案：本轮最终回复的正文。
 * 姓名由外层 AssistantTurn 统一展示，这里只负责正文气泡。
 */
defineProps<{ text: string }>()
</script>

<template>
  <div class="answer">
    <p>{{ text }}</p>
  </div>
</template>

<style scoped lang="scss">
.answer {
  max-width: min(100%, 100rem);
  padding: 0.8rem 1.2rem;
  border: 0.1rem solid var(--line);
  border-radius: 1rem;
  background: var(--panel);
}

p {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text);
}
</style>
