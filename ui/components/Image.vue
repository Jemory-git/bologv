<script setup lang="ts">
/**
 * 双来源图片：优先展示上游 URL，URL 失效后回退本地路径。
 *
 * urlExpired 与 pathInvalid 分别记录两个来源的加载结果，避免 URL 失败时
 * 误伤仍然可用的持久副本，也避免在两个失效地址之间反复切换。
 * 图片右上角在 hover 时浮出「打开目录」按钮，只上报 reveal，具体动作由使用方决定。
 */
import { computed, ref, watch } from 'vue'
import IconFolderOpen from '~icons/icon-park-outline/folder-open'
import { referenceContentUrl } from '@ui/http/references.ts'

const props = defineProps<{
  url?: string
  path: string
  alt: string
}>()
const emit = defineEmits<{
  invalid: []
  reveal: []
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

/** 缩略图整体可点击预览，按钮的点击不能冒泡出去。 */
function onReveal(event: MouseEvent): void {
  event.stopPropagation()
  emit('reveal')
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
  <div v-if="src !== ''" class="frame">
    <img class="image" :src="src" :alt="alt" loading="lazy" @error="onError" />
    <button v-if="path !== ''" class="reveal" type="button" title="打开所在目录" aria-label="打开所在目录"
      @click="onReveal">
      <IconFolderOpen :size="14" />
    </button>
  </div>
  <span v-else class="missing" :title="path">
    <span class="missing-label">图片已丢失</span>
    <span class="name">{{ alt }}</span>
  </span>
</template>

<style scoped lang="scss">
.frame {
  position: relative;
  display: block;

  .image {
    display: block;
    max-width: 100%;
  }

  // hover 图片时浮出；隐藏态不接收指针，避免遮住缩略图的点击预览。
  .reveal {
    position: absolute;
    top: 0.6rem;
    right: 0.6rem;
    display: grid;
    place-items: center;
    width: 2.4rem;
    height: 2.4rem;
    border-radius: 0.5rem;
    background: color-mix(in srgb, var(--panel) 85%, transparent);
    color: var(--muted);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.14s ease, color 0.14s ease;

    &:hover {
      color: var(--accent);
    }

    &:focus-visible {
      opacity: 1;
      pointer-events: auto;
    }
  }

  &:hover .reveal {
    opacity: 1;
    pointer-events: auto;
  }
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
