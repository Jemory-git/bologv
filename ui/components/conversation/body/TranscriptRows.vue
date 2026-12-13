<script setup lang="ts">
/**
 * 对话行渲染：把投影好的 rows 渲染成通知 / 任务 / 用户消息 / 助手轮次。
 *
 * 主对话（Body）与子会话（SessionTranscript）共用这一套渲染，差异只在外壳布局与 who 署名；
 * 本组件不包布局容器，行间距由调用方的 rows 容器决定。
 */
import AssistantTurn from './AssistantTurn.vue'
import SystemNotice from './SystemNotice.vue'
import TaskRow from './TaskRow.vue'
import UserMessage from './UserMessage.vue'

import type { TranscriptRow } from './transcript.ts'

//states
defineProps<{ rows: readonly TranscriptRow[]; sessionId: string | null; who?: string }>()
</script>

<template>
  <template v-for="(row, index) in rows" :key="`${sessionId ?? 'draft'}:${index}`">
    <SystemNotice v-if="row.kind === 'notice'" :text="row.text" :tone="row.tone" />
    <TaskRow v-else-if="row.kind === 'task'" :text="row.text" />
    <UserMessage v-else-if="row.kind === 'user'" :text="row.text" :references="row.references" />
    <AssistantTurn v-else :row="row" :session-id="sessionId" :who="who" />
  </template>
</template>
