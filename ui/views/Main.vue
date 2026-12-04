<script setup lang="ts">
  /**
   * 主区域：sidebar.panels 的视图插口。
   *
   * PairViewSocket 负责「有插件视图就渲染它、否则渲染默认内容」；
   * 这里只提供默认页（ChatView，自包含状态）。
   */
  import ChatView from '@ui/views/ChatView.vue'
  import PairViewSocket from '@ui/components/sockets/PairViewSocket.vue'
  import { sidebarPanels } from '@ui/slots'
</script>

<template>
  <PairViewSocket :slot="sidebarPanels">
    <ChatView />
  </PairViewSocket>
</template>
