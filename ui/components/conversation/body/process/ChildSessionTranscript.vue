<script setup lang="ts">
/**
 * 子会话记录渲染：给定 sessionId，加载历史并实时投影成子会话记录。
 *
 * 模态（ChildSessionDrilldown）与主记录内嵌块（ChildSessionBlock）共用——
 * 两者只差外壳，数据流与加载保证收敛在 useChildSessionTranscript。
 *
 * 用 child 变体投影：首条输入显示为任务行而非用户气泡；逐轮不渲染助手署名
 * （执行器名由外层 ChildSessionBlock 的折叠标题标注）。
 * 不套主对话 Body——那会带进空状态引导与用户气泡语义，与「内部执行过程」不符。
 */
import { computed } from 'vue'
import { useChildSessionTranscript } from '@ui/composables/use-child-session-transcript.ts'
import AssistantTurn from '../turn/AssistantTurn.vue'
import SystemNotice from '../row/SystemNotice.vue'
import TaskRow from '../row/TaskRow.vue'
import { projectTranscript } from '../projection.ts'

//states
const props = defineProps<{ sessionId: string }>()

const { entries, running, loading, error } = useChildSessionTranscript(props.sessionId)

//computed
const rows = computed(() => projectTranscript(entries.value, running.value, { variant: 'child' }))
</script>

<template>
  <div class="session-transcript">
    <p v-if="loading" class="hint">加载中…</p>
    <p v-else-if="error !== null" class="hint error">{{ error }}</p>
    <div v-else class="rows">
      <template v-for="(row, index) in rows" :key="`${sessionId}:${index}`">
        <SystemNotice v-if="row.kind === 'notice'" :text="row.text" :tone="row.tone" />
        <TaskRow v-else-if="row.kind === 'task'" :text="row.text" />
        <AssistantTurn v-else-if="row.kind === 'assistant-turn'" :row="row" :session-id="sessionId" />
      </template>
    </div>
  </div>
</template>

<style scoped lang="scss">
.session-transcript {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 1rem;

  .hint {
    margin: 2rem 0;
    color: var(--muted);
    font-size: 1.3rem;
    text-align: center;

    &.error {
      color: var(--danger, #e5484d);
    }
  }

  // 子会话记录比主对话紧凑：间距更小，滚动交给父容器。
  .rows {
    display: flex;
    flex-direction: column;
    gap: 1.2rem;
  }
}
</style>
