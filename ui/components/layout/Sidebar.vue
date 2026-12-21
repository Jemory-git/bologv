<script setup lang="ts">
  /**
   * 侧边栏容器：自上而下六块。
   *
   *   1. SidebarHeader  —— 品牌
   *   2. PanelList      —— 插件主导航
   *   3. NewSessionBar  —— 新建会话 + 搜索（全局入口）
   *   4. ProjectPanel   —— 自定义项目（限高，超出内部滚动）
   *   5. DefaultPanel   —— 默认项目会话（占满剩余高度，超出内部滚动）
   *   6. SidebarFooter  —— 模型 / 工具 / 设置入口
   *
   * 高度分配由各块自身声明：2、3、6 按内容固定，4 限高，5 吃掉剩余空间。
   * 这里只做纵向排列，不干预各块尺寸。
   */
  import DefaultPanel from '@ui/components/sidebar/DefaultPanel.vue'
  import NewSessionBar from '@ui/components/sidebar/NewSessionBar.vue'
  import PanelList from '@ui/components/sidebar/PanelList.vue'
  import ProjectPanel from '@ui/components/sidebar/ProjectPanel.vue'
  import SidebarFooter from '@ui/components/sidebar/SidebarFooter.vue'
  import SidebarHeader from '@ui/components/sidebar/SidebarHeader.vue'

  const emit = defineEmits<{
    (e: 'open-model'): void
    (e: 'open-model-preferences'): void
    (e: 'open-agents'): void
    (e: 'open-tools'): void
    (e: 'open-skills'): void
    (e: 'open-sandbox'): void
    (e: 'create-project'): void
  }>()
</script>

<template>
  <div class="sidebar-content">
    <SidebarHeader />
    <PanelList />
    <NewSessionBar />
    <ProjectPanel @create-project="emit('create-project')" />
    <DefaultPanel />
    <SidebarFooter @open-model="emit('open-model')" @open-model-preferences="emit('open-model-preferences')"
      @open-agents="emit('open-agents')" @open-tools="emit('open-tools')" @open-skills="emit('open-skills')"
      @open-sandbox="emit('open-sandbox')" />
  </div>
</template>

<style scoped lang="scss">
  // 纵向排列容器。各块高度由自身声明（固定内容高 / 限高 / 吃剩余），这里不干预，
  // 避免父组件去匹配子组件内部类名。
  .sidebar-content {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
</style>
