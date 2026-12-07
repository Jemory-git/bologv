<script setup lang="ts">
/**
 * 思考行：默认只显示一行摘要（字数 + 首个非空行）。
 * 展开时才按事件 seq 读取全文；全文可能很长，限高滚动，不截断。
 */
import { computed, ref } from 'vue'
import { getSessionReasoning } from '@ui/http/sessions.ts'

/** 会话内已取到的思考全文：展开/收起、行重渲染都不重复请求。 */
const cache = new Map<string, string>()

//states
const props = defineProps<{
  sessionId: string | null
  seq: number
  chars: number
  preview: string
}>()

const text = ref<string | null>(cache.get(cacheKey()) ?? null)
const loading = ref(false)
const failed = ref(false)

//computed
const formattedChars = computed(() => props.chars.toLocaleString('zh-CN'))

//methods
function cacheKey(): string {
  return `${props.sessionId ?? ''}:${props.seq}`
}

async function load(): Promise<void> {
  const id = props.sessionId
  if (id === null) {
    failed.value = true
    return
  }
  loading.value = true
  const [, body] = await getSessionReasoning(id, props.seq)
  loading.value = false
  if (body.code !== 0 || body.data === undefined) {
    failed.value = true
    return
  }
  text.value = body.data.text
  cache.set(cacheKey(), body.data.text)
}

function onToggle(event: Event): void {
  const open = (event.target as HTMLDetailsElement).open
  if (open && text.value === null && !loading.value && !failed.value) void load()
}
</script>

<template>
  <details class="reasoning" @toggle="onToggle">
    <summary>
      <span class="chev" aria-hidden="true">›</span>
      <span class="label">思考</span>
      <span class="chars">{{ formattedChars }} 字</span>
      <span v-if="preview !== ''" class="preview">{{ preview }}</span>
    </summary>
    <pre v-if="text !== null" class="full">{{ text }}</pre>
    <p v-else-if="loading" class="hint">读取中…</p>
    <p v-else-if="failed" class="hint error">思考记录读取失败</p>
  </details>
</template>

<style scoped lang="scss">
.reasoning {
  summary {
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    padding: 0.2rem 0;
    cursor: pointer;
    list-style: none;
    color: var(--muted);
    font: 1.1rem var(--mono);

    &:hover,
    &:focus-visible {
      color: var(--text);
    }

    &::-webkit-details-marker {
      display: none;
    }
  }

  .label {
    flex: none;
  }

  .chars {
    flex: none;
    opacity: 0.7;
  }

  .preview {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    opacity: 0.6;
  }

  .chev {
    flex: none;
    transition: transform 120ms ease;
  }

  &[open] .chev {
    transform: rotate(90deg);
  }

  .full {
    max-height: 12rem;
    margin: 0.4rem 0 0;
    padding: 0.5rem;
    overflow-y: auto;
    scrollbar-width: thin;
    color: var(--muted);
    font: 1.1rem/1.7 var(--mono);
    white-space: pre-wrap;
    word-break: break-word;
    background-color: var(--bar);
    border-radius: 0.5rem;
  }

  .hint {
    margin: 0.4rem 0 0;
    color: var(--muted);
    font: 1.1rem var(--mono);
  }

  .hint.error {
    color: var(--fail);
  }
}
</style>
