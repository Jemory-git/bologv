<script setup lang="ts">
/**
 * 思考行：默认只显示一行摘要（「思考」）。
 * 展开时才按事件 seq 读取全文；全文可能很长，限高滚动，不截断。
 */
import { ref } from 'vue'
import Collapsible from '@ui/components/common/Collapsible.vue'
import { getSessionReasoning } from '@ui/http/sessions.ts'

/** 会话内已取到的思考全文：展开/收起、行重渲染都不重复请求。 */
const cache = new Map<string, string>()

//states
const props = defineProps<{
  sessionId: string | null
  seq: number
  /** 展示名；过程步默认「思考」，计划块传「规划思路」以区分。 */
  label?: string
}>()

const text = ref<string | null>(cache.get(cacheKey()) ?? null)
const loading = ref(false)
const failed = ref(false)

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

//events
/** 首次展开才拉取；已缓存 / 加载中 / 已失败都不重复请求。 */
function onFirstOpen(): void {
  if (text.value === null && !loading.value && !failed.value) void load()
}
</script>

<template>
  <Collapsible class="reasoning" @first-open="onFirstOpen">
    <template #summary>
      <span class="label">{{ label ?? '思考' }}</span>
    </template>
    <pre v-if="text !== null" class="full">{{ text }}</pre>
    <p v-else-if="loading" class="hint">读取中…</p>
    <p v-else-if="failed" class="hint error">思考记录读取失败</p>
  </Collapsible>
</template>

<style scoped lang="scss">
.reasoning {
  :deep(summary) {
    align-items: baseline;
    gap: 0.6rem;
    padding: 0.2rem 0;
    color: var(--dim);
    font: 1.1rem var(--mono);

    &:hover,
    &:focus-visible {
      color: var(--muted);
    }
  }

  .label {
    flex: none;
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
