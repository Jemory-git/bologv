<script setup lang="ts">
/**
 * 图片预览：滚轮缩放、按住拖拽移动，双击回到适应窗口。
 *
 * 缩放以光标为锚点：光标下的像素在缩放前后保持不动，画面不会从鼠标下溜走。
 * 位移始终被夹在「图片不脱离容器」的范围内，未放大时拖拽无效；
 * 缩放因子用指数映射，触控板的小幅滚动也能平滑缩放。
 */
import { computed, ref } from 'vue'

defineProps<{ src: string }>()

/** 缩放下限：低于吸附值只会得到一团模糊；上限：远超原始像素没有观察价值。 */
const MIN_SCALE = 0.2
const MAX_SCALE = 8

//states
const stageRef = ref<HTMLElement | null>(null)
const imageRef = ref<HTMLImageElement | null>(null)
const scale = ref(1)
const offset = ref({ x: 0, y: 0 })
const dragging = ref(false)
/** 上一次指针位置，仅拖拽期间有效。 */
let lastPointer = { x: 0, y: 0 }

//computed
const transform = computed(
  () => `translate(${offset.value.x}px, ${offset.value.y}px) scale(${scale.value})`,
)

//methods
function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/** 位移上限：两侧留白对称，图片不脱离容器视野。 */
function clampOffset(): void {
  const stage = stageRef.value
  const image = imageRef.value
  if (stage === null || image === null) return
  // offsetWidth/offsetHeight 是布局尺寸，不受 transform 影响。
  // 用绝对值：图片比容器小时可在容器内滑动，比容器大时可拖到边缘贴合；
  // 若只取「图片 − 容器」，未超出容器的图片上限恒为 0，拖动会表现为完全失效。
  const maxX = Math.abs(stage.clientWidth - image.offsetWidth * scale.value) / 2
  const maxY = Math.abs(stage.clientHeight - image.offsetHeight * scale.value) / 2
  offset.value = {
    x: clamp(offset.value.x, -maxX, maxX),
    y: clamp(offset.value.y, -maxY, maxY),
  }
}

/** 以光标为锚点缩放：光标下的图片位置保持不动。 */
function zoomAt(ratio: number, clientX: number, clientY: number): void {
  const stage = stageRef.value
  if (stage === null) return
  const next = clamp(scale.value * ratio, MIN_SCALE, MAX_SCALE)
  if (next === scale.value) return

  const rect = stage.getBoundingClientRect()
  // 光标相对容器中心的坐标；transform-origin 为 center，位移也以这里为基准。
  const px = clientX - (rect.left + rect.width / 2)
  const py = clientY - (rect.top + rect.height / 2)
  const grow = next / scale.value
  offset.value = {
    x: px - (px - offset.value.x) * grow,
    y: py - (py - offset.value.y) * grow,
  }
  scale.value = next
  clampOffset()
}

/** 回到适应窗口：缩放与位移一起归零。 */
function reset(): void {
  scale.value = 1
  offset.value = { x: 0, y: 0 }
}

//events
/** 指数映射：deltaY 越小变化越缓，触控板与滚轮的步长差异被自然抹平。 */
function onWheel(event: WheelEvent): void {
  zoomAt(Math.exp(-event.deltaY * 0.002), event.clientX, event.clientY)
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  const stage = stageRef.value
  if (stage === null) return
  dragging.value = true
  lastPointer = { x: event.clientX, y: event.clientY }
  stage.setPointerCapture(event.pointerId)
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging.value) return
  offset.value = {
    x: offset.value.x + event.clientX - lastPointer.x,
    y: offset.value.y + event.clientY - lastPointer.y,
  }
  lastPointer = { x: event.clientX, y: event.clientY }
  clampOffset()
}

function onPointerUp(event: PointerEvent): void {
  if (!dragging.value) return
  dragging.value = false
  const stage = stageRef.value
  if (stage !== null && stage.hasPointerCapture(event.pointerId)) {
    stage.releasePointerCapture(event.pointerId)
  }
}
</script>

<template>
  <figure ref="stageRef" class="stage" :class="{ dragging }" @wheel.prevent="onWheel"
    @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp"
    @pointercancel="onPointerUp" @dblclick="reset">
    <img ref="imageRef" class="image" :src="src" alt="" draggable="false" :style="{ transform }" />
  </figure>
</template>

<style scoped lang="scss">
.stage {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  margin: 0;
  overflow: hidden;
  cursor: grab;
  // 触屏上由指针事件接管手势，避免与浏览器自身的平移/缩放手势打架。
  touch-action: none;

  &.dragging {
    cursor: grabbing;
  }

  .image {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    user-select: none;
    -webkit-user-drag: none;
    will-change: transform;
  }
}
</style>
