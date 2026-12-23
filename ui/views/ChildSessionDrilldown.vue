<script setup lang="ts">
/**
 * 子会话下钻：只读模态外壳，记录渲染交给 ChildSessionTranscript。
 *
 * 没有输入区、不能切换或重命名——子会话的生命周期由父会话的 dispatch 管理。
 * 加载保证（先订阅再拉历史 + seq 去重）收敛在 useChildSessionTranscript。
 */
import ChildSessionTranscript from '@ui/components/conversation/body/process/ChildSessionTranscript.vue'

//states
defineProps<{ sessionId: string }>()
</script>

<template>
  <div class="drilldown thin-bar">
    <ChildSessionTranscript :session-id="sessionId" />
  </div>
</template>

<style scoped lang="scss">
.drilldown {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 0.4rem 0.4rem 1.2rem;
  overflow-y: auto;
}
</style>
