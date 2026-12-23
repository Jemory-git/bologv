<script setup lang="ts">
/**
 * Markdown 正文：把模型输出的 Markdown 渲染成排版后的 HTML。
 * 只负责排版与样式，解析和清洗在 markdown.ts。
 */
import { computed } from 'vue'
import { renderMarkdown } from './markdown.ts'

// states
const props = defineProps<{ text: string }>()

// computed
const html = computed(() => renderMarkdown(props.text))
</script>

<template>
  <div class="markdown" v-html="html" />
</template>

<style scoped lang="scss">
.markdown {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  min-width: 0;
  /* 默认按正文强档着色；调用方可用 --markdown-text 下调一档（如过程说明）。 */
  color: var(--markdown-text, var(--text-strong));
  line-height: 1.7;
  word-break: break-word;

  :deep(p) {
    margin: 0;
  }

  :deep(h1),
  :deep(h2),
  :deep(h3),
  :deep(h4) {
    margin: 0;
    font-weight: 600;
    line-height: 1.4;
  }

  :deep(h1) {
    font-size: 1.8rem;
  }

  :deep(h2) {
    font-size: 1.6rem;
  }

  :deep(h3) {
    font-size: 1.4rem;
  }

  :deep(h4) {
    font-size: 1.3rem;
  }

  /* 列表不能用 flex 排列：flex 会把 li 的 display 块级化，序号与圆点全部消失。 */
  :deep(ul),
  :deep(ol) {
    margin: 0;
    padding-left: 2rem;
  }

  :deep(li) {
    margin: 0.2rem 0;
  }

  :deep(a) {
    color: var(--accent);
    text-decoration: none;

    &:hover {
      text-decoration: underline;
    }
  }

  :deep(strong) {
    font-weight: 600;
  }

  :deep(del) {
    color: var(--muted);
  }

  :deep(code) {
    padding: 0.1rem 0.4rem;
    background: var(--panel-2);
    border-radius: 0.3rem;
    font: 1.2rem var(--mono);
  }

  :deep(pre) {
    margin: 0;
    padding: 0.8rem 1rem;
    overflow-x: auto;
    background: var(--bar);
    border: 0.1rem solid var(--line);
    border-radius: 0.6rem;
    scrollbar-width: thin;
  }

  :deep(pre code) {
    padding: 0;
    background: none;
    font: 1.2rem/1.6 var(--mono);
  }

  :deep(blockquote) {
    margin: 0;
    padding-left: 1rem;
    border-left: 0.2rem solid var(--line);
    color: var(--muted);
  }

  :deep(hr) {
    width: 100%;
    margin: 0;
    border: 0;
    border-top: 0.1rem solid var(--line);
  }

  :deep(table) {
    border-collapse: collapse;
    font-size: 1.3rem;
  }

  :deep(th),
  :deep(td) {
    padding: 0.4rem 0.8rem;
    border: 0.1rem solid var(--line);
    text-align: left;
  }

  :deep(th) {
    background: var(--panel);
    font-weight: 600;
  }

  :deep(img) {
    max-width: 100%;
    border-radius: 0.6rem;
  }
}
</style>
