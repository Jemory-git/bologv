<script setup lang="ts">
/**
 * 折叠块薄壳：只提供 <details> 结构、open 状态同步与 › 指示器。
 *
 * - 传 :open 即受控：prop 变化时强制同步到 DOM；用户切换会 emit update:open，
 *   父组件不接也不影响——DOM 跟随用户，直到 prop 再次变化覆盖（与旧的 expanded ref + watch 同语义）。
 * - 不传 open 即非受控：内部自管理。
 * - chevron 控制是否渲染 ›；dot / label 等组件特定内容走 #summary 插槽。
 * - first-open 在首次展开（含初始即开）时触发一次，供懒加载 / 懒挂载使用。
 *
 * 组件特定样式（color / font / padding / gap / align-items）留在使用方，通过 :deep() 覆盖；
 * 这里只给结构，并以 `> summary` 直接子代限定 chev 旋转，避免后代选择器误伤嵌套块的内层指示器。
 */
import { onMounted, ref, watch } from 'vue'

//states
const props = withDefaults(
  defineProps<{
    open?: boolean
    chevron?: boolean
  }>(),
  {
    open: undefined,
    chevron: true,
  },
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  'first-open': []
}>()

/** DOM 开合状态的内部镜像：非受控时是唯一来源；受控时由 prop 变化覆盖。 */
const isOpen = ref(props.open ?? false)
/** first-open 只触发一次。 */
let firstFired = false

//events
function onToggle(event: Event): void {
  const open = (event.target as HTMLDetailsElement).open
  isOpen.value = open
  emit('update:open', open)
  if (open && !firstFired) {
    firstFired = true
    emit('first-open')
  }
}

//hooks
watch(
  () => props.open,
  (value) => {
    if (value !== undefined) isOpen.value = value
  },
)

onMounted(() => {
  if (isOpen.value && !firstFired) {
    firstFired = true
    emit('first-open')
  }
})
</script>

<template>
  <details class="collapsible" :open="isOpen" @toggle="onToggle">
    <summary>
      <span v-if="chevron" class="chev" aria-hidden="true">›</span>
      <slot name="summary" />
    </summary>
    <slot />
  </details>
</template>

<style scoped lang="scss">
.collapsible {
  summary {
    display: flex;
    align-items: center;
    cursor: pointer;
    list-style: none;

    &::-webkit-details-marker {
      display: none;
    }
  }

  .chev {
    flex: none;
    transition: transform 120ms ease;
  }

  // 直接子代 summary：嵌套 Collapsible 时不误伤内层 chev。
  &[open] > summary .chev {
    transform: rotate(90deg);
  }
}
</style>
