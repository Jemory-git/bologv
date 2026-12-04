<script setup lang="ts">
  /**
   * 配对插口（入口侧）：消费 PairSlot，只渲染 entry。
   *
   * 用法：<PairEntrySocket :slot="sidebarPanels" />
   *
   * 每个 entry 会自动收到两个额外 props（见 PairEntryControl）：
   *   active: boolean —— 当前是否被选中
   *   select: () => void —— 点击时调用以选中自己（已选中时重复点击无 effect）
   * 入口组件不需要知道自己的 pair id，选中态由这里绑定。
   */
  import type { PairSlot } from '@ui/slots'

  defineProps<{ slot: PairSlot<any, any> }>()
</script>

<template>
  <component v-for="pair in slot.pairs" :key="pair.id" :is="pair.entry.component" v-bind="{
    ...pair.entry.props(),
    active: slot.activeId.value === pair.id,
    select: () => slot.select(pair.id),
  }" />
</template>
