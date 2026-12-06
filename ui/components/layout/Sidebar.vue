<script setup lang="ts">
  /**
   * 侧边栏容器：头部、主导航、会话列表、版本号。
   *
   * 会话数据与交互由 SessionList 直接对接 sessions / chat store，
   * 本组件不再承担透传职责。
   */
  import PanelList from '@ui/components/sidebar/PanelList.vue'
  import SessionList from '@ui/components/sidebar/SessionList.vue'
  import SidebarFooter from '@ui/components/sidebar/SidebarFooter.vue'
  import SidebarHeader from '@ui/components/sidebar/SidebarHeader.vue'

  const emit = defineEmits<{
    (e: 'open-model'): void
    (e: 'open-model-preferences'): void
    (e: 'open-agents'): void
    (e: 'open-tools'): void
    (e: 'open-skills'): void
    (e: 'open-workspace'): void
  }>()
</script>

<template>
  <div class="sidebar-content">
    <SidebarHeader />
    <PanelList />
    <SessionList />
    <SidebarFooter @open-model="emit('open-model')" @open-model-preferences="emit('open-model-preferences')"
      @open-agents="emit('open-agents')" @open-tools="emit('open-tools')" @open-skills="emit('open-skills')"
      @open-workspace="emit('open-workspace')" />
  </div>
</template>

<style scoped lang="scss">
.sidebar-content {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
</style>
