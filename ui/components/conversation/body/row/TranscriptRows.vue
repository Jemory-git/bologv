<script setup lang="ts">
/**
 * 主对话行渲染：把投影好的 rows 渲染成通知 / 用户消息 / 移交分隔 / 助手轮次。
 *
 * 主对话专用（Body 调用）。子会话有自己的分发器（ChildSessionTranscript 内联），不复用本组件——
 * 子会话的行集合是 task / assistant-turn，与主对话不同，共享会给双方都留下死分支。
 * 本组件不包布局容器，行间距由调用方的 rows 容器决定。
 */
import HandoffNotice from './HandoffNotice.vue'
import SystemNotice from './SystemNotice.vue'
import UserMessage from './UserMessage.vue'
import AssistantTurn from '../turn/AssistantTurn.vue'

import type { TranscriptRow } from '../projection.ts'

//states
defineProps<{ rows: readonly TranscriptRow[]; sessionId: string | null; who?: string }>()
</script>

<template>
  <template v-for="(row, index) in rows" :key="`${sessionId ?? 'draft'}:${index}`">
    <SystemNotice v-if="row.kind === 'notice'" :text="row.text" :tone="row.tone" />
    <UserMessage v-else-if="row.kind === 'user'" :text="row.text" :references="row.references" />
    <HandoffNotice v-else-if="row.kind === 'handoff'" :from="row.from" :to="row.to" :reason="row.reason" />
    <AssistantTurn v-else-if="row.kind === 'assistant-turn'" :row="row" :session-id="sessionId" :who="who" />
  </template>
</template>
