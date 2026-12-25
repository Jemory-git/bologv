<script setup lang="ts">
/**
 * 一轮助手输出：姓名只出现一次，随后是计划锚点、过程块、待裁决审批、最终答案与产出。
 * 待裁决审批卡放在过程块之外，过程块折叠时仍直接可见。
 * 中止原因存在事件里供排查，界面暂不展示。
 * 运行总时长取本轮首末事件时间戳；本轮仍在运行时按当前时钟实时续算。
 */
import { computed, onUnmounted, ref, watch } from 'vue'
import ApprovalCard from './ApprovalCard.vue'
import Artifacts from './Artifacts.vue'
import PlanAnchor from './PlanAnchor.vue'
import { formatDuration } from '../duration.ts'
import { pendingApprovalsOf } from './pending-approvals.ts'
import MessageText from '../text/MessageText.vue'
import ProcessBlock from '../process/ProcessBlock.vue'
import { useApprovalStore } from '@ui/stores/approval.ts'

import type { TranscriptRow } from '../projection.ts'

type AssistantTurnRow = Extract<TranscriptRow, { kind: 'assistant-turn' }>

// states
const props = defineProps<{ row: AssistantTurnRow; sessionId: string | null; who?: string }>()
const approvalStore = useApprovalStore()
/** 实时时钟：运行中的轮次据此续算已用时长；结束后不再跳动。 */
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | undefined

// computed
/** 运行总时长：已结束用末事件时间戳，运行中跟随当前时钟。服务器与界面同机同时钟。 */
const durationLabel = computed(() => {
  const end = props.row.active ? now.value : props.row.endedAt
  return formatDuration(end - props.row.startedAt)
})

/** 本轮所有挂起审批：渲染在过程块之外，过程块折叠时仍直接可见可裁决。 */
const pendingApprovals = computed(() =>
  props.row.steps.flatMap((step) =>
    step.calls.flatMap((pair) =>
      pendingApprovalsOf(pair, approvalStore.ready, approvalStore.pendingIds),
    ),
  ),
)

// hooks
/** 仅运行中的轮次开秒表；结束时停表，避免空转与残留定时器。 */
watch(
  () => props.row.active,
  (active) => {
    if (ticker !== undefined) {
      clearInterval(ticker)
      ticker = undefined
    }
    if (!active) return
    now.value = Date.now()
    ticker = setInterval(() => {
      now.value = Date.now()
    }, 1000)
  },
  { immediate: true },
)

onUnmounted(() => {
  if (ticker !== undefined) clearInterval(ticker)
})
</script>

<template>
  <article class="assistant-turn">
    <div class="who" v-if="who">{{ who }}</div>
    <div class="content">
      <PlanAnchor
        v-for="(anchor, index) in row.planAnchors"
        :key="`${anchor.planId}:${index}`"
        :anchor="anchor"
      />
      <ProcessBlock
        v-if="row.steps.length > 0"
        :steps="row.steps"
        :active="row.active"
        :session-id="sessionId"
        :duration="durationLabel"
      />
      <div v-if="pendingApprovals.length > 0" class="approvals">
        <ApprovalCard v-for="approval in pendingApprovals" :key="approval.requestId" :approval="approval" />
      </div>
      <MessageText v-if="row.answer !== undefined && row.answer !== ''" :text="row.answer" />
      <Artifacts v-if="row.artifacts.length > 0" :files="row.artifacts" />
    </div>
  </article>
</template>

<style scoped lang="scss">
.assistant-turn {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  align-self: flex-start;
  width: min(86%, 100rem);
}

.who {
  color: var(--muted);
  font: 1.1rem var(--mono);
}

.content {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  min-width: 0;
}

.approvals {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
</style>
