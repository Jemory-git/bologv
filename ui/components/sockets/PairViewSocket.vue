<script setup lang="ts">
  /**
   * 配对插口（视图侧）：消费 PairSlot，渲染当前选中项的 view。
   *
   * 用法：<PairViewSocket :slot="sidebarPanels"><ConversationView /></PairViewSocket>
   *
   * 未选中任何条目时渲染默认内容（调用方的默认插槽）——
   * 「没有插件视图时显示什么」属于插口语义，由使用处决定，布局组件不再各自拼 v-if。
   */
  import type { PairSlot } from '@ui/slots'

  //props
  const props = defineProps<{ slot: PairSlot<any, any> }>()

  //states
  /** 当前选中的配对；null 时渲染默认内容。 */
  const active = props.slot.active
</script>

<template>
  <component v-if="active !== null" :key="active.id" :is="active.view.component"
    v-bind="active.view.props()" />
  <slot v-else />
</template>
