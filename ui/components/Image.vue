<script setup lang="ts">
/**
 * 双来源图片：优先展示上游 URL，URL 失效后回退本地路径。
 *
 * urlExpired 与 pathInvalid 分别记录两个来源的加载结果，避免 URL 失败时
 * 误伤仍然可用的持久副本，也避免在两个失效地址之间反复切换。
 */
import { computed, ref, watch } from 'vue'
import { referenceContentUrl } from '@ui/http/references.ts'

const props = defineProps<{
  url?: string
  path: string
  alt: string
}>()
const emit = defineEmits<{
  invalid: []
}>()

//states
const urlExpired = ref(false)
const pathInvalid = ref(false)
const source = computed<'url' | 'path' | 'none'>(() => {
  if (!urlExpired.value && props.url !== undefined && props.url !== '') return 'url'
  if (!pathInvalid.value && props.path !== '') return 'path'
  return 'none'
})
const src = computed(() => {
  if (source.value === 'url') return props.url ?? ''
  if (source.value === 'path') return referenceContentUrl(props.path)
  return ''
})

//events
function onError(): void {
  if (source.value === 'url') {
    urlExpired.value = true
    return
  }
  if (source.value === 'path') {
    pathInvalid.value = true
    emit('invalid')
  }
}

//hooks
watch(
  () => [props.url, props.path],
  () => {
    urlExpired.value = false
    pathInvalid.value = false
  },
)

//expose
defineExpose({ urlExpired, pathInvalid })
</script>

<template>
  <img v-if="src !== ''" class="image" :src="src" :alt="alt" loading="lazy" @error="onError" />
  <span v-else class="missing" :title="path">
    <span class="missing-label">图片已丢失</span>
    <span class="name">{{ alt }}</span>
  </span>
</template>

<style scoped lang="scss">
.image {
  display: block;
  max-width: 100%;
}

.missing {
  display: grid;
  gap: 0.3rem;
  place-items: center;
  align-content: center;
  width: 100%;
  height: 12rem;
  border: 0.1rem dashed var(--line);
  border-radius: 0.8rem;
  background: var(--panel-2);

  .missing-label,
  .name {
    max-width: 16rem;
    overflow: hidden;
    color: var(--muted);
    font: 0.95rem/1.4 var(--mono);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
