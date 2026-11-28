<script setup lang="ts">
/**
 * 对话记录：唯一滚动容器，把事件行映射成消息、工具运行组或系统提示。
 * 连续工具事件按轮聚合成一个可折叠运行组；call/result 按 callId 配对。
 * 工具产出的文件（图片、文档等）单独收集，补在该轮回复之后。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { extractArtifacts } from '@ui/types/view-model.ts'
import Artifacts from './Artifacts.vue'
import Empty from './empty.vue'
import MessageItem from './MessageItem.vue'
import SystemNotice from './SystemNotice.vue'
import ToolRunGroup from './ToolRunGroup.vue'
import TurnStatus from './TurnStatus.vue'
import type { ReferenceMeta } from '@pkg/session'
import type { ToolArtifact } from '@pkg/tools/types.ts'
import type { ChatEntry, ToolCallPair } from '@ui/types/view-model.ts'

type Row =
  | { kind: 'notice'; text: string; tone?: 'notice' | 'error' }
  | { kind: 'message'; role: 'user' | 'assistant'; text: string; references?: ReferenceMeta[] }
  | { kind: 'tool-run'; calls: ToolCallPair[] }
  | { kind: 'artifacts'; files: ToolArtifact[] }

//states
const props = defineProps<{ entries: readonly ChatEntry[]; pending: boolean }>()
const list = ref<HTMLElement | null>(null)
const rows = computed<Row[]>(() => groupRows(props.entries))

//methods
/** 消息 / 提示打断分组；两条消息之间的工具事件同属一轮运行。 */
function groupRows(entries: readonly ChatEntry[]): Row[] {
  const rows: Row[] = []
  let run: ToolCallPair[] | null = null
  // 本轮产出：先攒着，等这条回复（assistant/message）出现后再一次性补在它后面。
  // 位置由「回复」锚定而不是由「运行过程」锚定 —— 成果属于这一轮的结论，不属于过程记录。
  let taArr: ToolArtifact[] = []

  const groupedToolMsgStart = (): ToolCallPair[] => {
    if (run !== null) return run
    const fresh: ToolCallPair[] = []
    run = fresh
    rows.push({ kind: 'tool-run', calls: fresh })
    return fresh
  }

  const groupedToolMsgEnd = (): void => {
    run = null
  }

  /** 把攒下的产出补成一行；没有产出时不占位。 */
  const flushArtifacts = (): void => {
    if (taArr.length === 0) return
    rows.push({ kind: 'artifacts', files: taArr })
    taArr = []
  }

  for (const entry of entries) {
    if (entry.kind !== 'event') {
      groupedToolMsgEnd()
      flushArtifacts()
      rows.push({ kind: 'notice', text: entry.text, tone: entry.kind === 'error' ? 'error' : 'notice' })
      continue
    }

    const event = entry.event
    switch (event.type) {
      case 'user/message':
        groupedToolMsgEnd()
        // 上一轮没有回复就结束时（被打断等），产出仍要落在它自己那一轮里。
        flushArtifacts()
        rows.push({ kind: 'message', role: 'user', text: event.text, references: event.references })
        break
      case 'assistant/message':
        groupedToolMsgEnd()
        // 空文本 assistant 事件仅携带推理信封，不渲染空气泡；产出继续攒到真正可见的回复之后。
        if (event.text !== '') {
          rows.push({ kind: 'message', role: 'assistant', text: event.text })
          flushArtifacts()
        }
        break
      case 'tool/call':
        groupedToolMsgStart().push({ call: event })
        break
      case 'tool/result': {
        const pair = groupedToolMsgStart().find((item) => item.call.callId === event.callId)
        if (pair !== undefined) pair.result = event
        taArr.push(...extractArtifacts(event))
        break
      }
    }
  }
  // 末尾仍停留在工具轮（没有后续回复）时，把产出补出来，避免成果随轮次丢失。
  groupedToolMsgEnd()
  if (!props.pending) flushArtifacts()
  return rows
}

function scrollToEnd(): void {
  const element = list.value
  if (element !== null) element.scrollTop = element.scrollHeight
}

//events
const emit = defineEmits<{ suggest: [text: string] }>()

//hooks
watch(
  () => [props.entries, props.pending] as const,
  () => {
    void nextTick(scrollToEnd)
  },
  { immediate: true },
)
</script>

<template>
  <div ref="list" class="transcript" aria-live="polite">
    <Empty v-if="rows.length === 0" @suggest="emit('suggest', $event)" />
    <template v-for="(row, index) in rows" :key="index">
      <SystemNotice v-if="row.kind === 'notice'" :text="row.text" :tone="row.tone" />
      <MessageItem v-else-if="row.kind === 'message'" :role="row.role" :text="row.text" :references="row.references" />
      <Artifacts v-else-if="row.kind === 'artifacts'" :files="row.files" />
      <ToolRunGroup v-else-if="row.kind === 'tool-run'" :calls="row.calls"
        :active="pending && index === rows.length - 1" />
    </template>
    <TurnStatus v-if="pending" />
  </div>
</template>

<style scoped lang="scss">
.transcript {
  width: 80%;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1.6rem;
  min-height: 0;
  padding: 2.4rem 2.4rem 1.2rem;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--bar) transparent;
}
</style>
