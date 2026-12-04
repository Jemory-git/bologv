<script setup lang="ts">
  /**
   * 单选插口：渲染 SingleSlot 当前显示的候选。
   *
   * 用法：<SingleSocket :slot="adPositionSlot" />
   *
   * 后注册者优先显示；当前候选撤销后自动回落到上一个，没有候选时不渲染内容。
   */
  import type { SingleSlot } from '@ui/slots'

  //props
  defineProps<{ slot: SingleSlot<any> }>()
</script>

<template>
  <component :is="slot.active.value?.component" v-bind="slot.active.value?.props()" />
</template>
