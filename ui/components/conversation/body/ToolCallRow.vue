<script setup lang="ts">
/**
 * 工具调用行：过程块内的紧凑单行记录。
 * 默认只占一行（状态点 + 工具名），点击展开参数与结果；
 * 状态点用颜色区分执行中、成功与失败。
 * 出现时的默认展开态由「观察工具调用」开关决定：开启则新行先展开、拿到结果即收起；
 * 关闭则新行默认收起。切换开关只影响此后出现的调用行，不回填已渲染的存量行。
 * 存在挂起审批时强制展开（含切换会话后已有挂起审批的场景），保证风险与按钮直接可见。
 */
import { computed, ref, watch } from 'vue'
import ApprovalCard from './ApprovalCard.vue'
import Collapsible from './Collapsible.vue'
import { useApprovalStore } from '@ui/stores/approval.ts'
import { useObserveToolCallStore } from '@ui/stores/observe-tool-call.ts'
import { useToolsStore } from '@ui/stores/tools.ts'

import type { ApprovalView, ToolCallPair } from './projection.ts'

//states
const props = defineProps<{ pair: ToolCallPair }>()

const tools = useToolsStore()
const observe = useObserveToolCallStore()
const approvalStore = useApprovalStore()
/** 只看出现那一刻的模式：之后切换开关不改写本行。 */
const expanded = ref(observe.observing)

//computed
/** 用户看到的短名称；原始 name 只作为 title 提示，工具已移除时回退成 name。 */
const uiName = computed(() => tools.uiNameOf(props.pair.call.name))

/** 挂起待裁决的审批：无裁决、调用无结果，且仍在主进程 pending 清单里（刷新后据此判活）。 */
const pendingApprovals = computed(() =>
  props.pair.result === undefined
    ? props.pair.approvals.filter((a) =>
      a.decision === undefined
      && (!approvalStore.ready || approvalStore.pendingIds.has(a.requestId)))
    : [],
)

/** 历史里停在 requested 但主进程已无挂起项的请求：不再显示可点按钮。 */
const staleApprovals = computed(() =>
  props.pair.result === undefined
    ? props.pair.approvals.filter((a) =>
      a.decision === undefined
      && approvalStore.ready
      && !approvalStore.pendingIds.has(a.requestId))
    : [],
)

const awaiting = computed(() => pendingApprovals.value.length > 0)

const status = computed(() => {
  if (awaiting.value) return 'awaiting'
  if (props.pair.approvals.some((approval) => approval.decision === 'deny')) return 'warn'
  if (props.pair.result === undefined) return 'call'
  return props.pair.result.ok ? 'ok' : 'fail'
})

const args = computed(() => JSON.stringify(props.pair.call.args, null, 2))

/** 已结算的裁决文案；未结算返回 null。多卡时各自一行。 */
function decisionLabel(approval: ApprovalView): string | null {
  if (approval.decision === undefined) return null
  const prefix = approval.name === 'network' ? '网络访问：' : ''
  if (approval.scope === 'abort') return `${prefix}已取消（按拒绝结算）`
  if (approval.decision === 'deny') return `${prefix}已拒绝`
  if (approval.scope === 'session') {
    return approval.name === 'network' ? '已允许 · 本会话内该域名不再询问' : '已允许 · 本会话内该工具不再询问'
  }
  return `${prefix}已允许（仅本次）`
}

//hooks
/** 拿到结果即收起自己：开关只决定新行出现时是否先展开。 */
watch(
  () => props.pair.result,
  (result) => {
    if (result !== undefined) expanded.value = false
  },
)

/** 审批请求到达或组件带着挂起审批挂载时立即展开：风险与按钮必须直接可见。
 *  immediate 覆盖切换会话/刷新后已有挂起审批；已裁决或已失效的存量行不展开。 */
watch(
  pendingApprovals,
  (approvals) => {
    if (approvals.length > 0) expanded.value = true
  },
  { immediate: true },
)
</script>

<template>
  <Collapsible class="tool-call" :class="status" v-model:open="expanded" :chevron="false">
    <template #summary>
      <span class="dot" :title="awaiting ? '等待审批' : undefined" />
      <span class="name" :title="pair.call.name">{{ uiName }}</span>
    </template>
    <!-- 审批卡：同一次调用可有多张（危险工具卡 + 陌生域网络卡），逐张展示风险与裁决按钮。 -->
    <ApprovalCard v-for="approval in pendingApprovals" :key="approval.requestId" :approval="approval" />
    <pre v-if="args !== '{}'" class="block thin-bar">{{ args }}</pre>
    <pre v-if="pair.result !== undefined" class="block thin-bar">{{ pair.result.content }}</pre>
    <!-- 审批结果/失效提示放在参数与结果之后，作为本轮调用的审计信息。 -->
    <p v-for="approval in staleApprovals" :key="approval.requestId" class="stale">
      审批请求已失效（对应运行已结束）。
    </p>
    <template v-for="approval in pair.approvals" :key="approval.requestId">
      <p v-if="decisionLabel(approval) !== null" class="decision" :class="approval.decision">
        {{ decisionLabel(approval) }}
      </p>
    </template>
  </Collapsible>
</template>

<style scoped lang="scss">
.tool-call {
  :deep(summary) {
    gap: 0.8rem;
    padding: 0.1rem 0;
    color: var(--dim);
    font: 1.1rem var(--mono);

    &:hover,
    &:focus-visible {
      color: var(--muted);
    }
  }

  .dot {
    flex: none;
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 99.9rem;
    background: var(--ok);
  }

  &.call .dot {
    background: var(--accent);
  }

  &.awaiting .dot {
    background: var(--warn);
    box-shadow: 0 0 0 0.2rem var(--warn-soft);
  }

  &.warn .dot {
    background: var(--warn);
  }

  &.fail .dot {
    background: var(--fail);
  }

  .stale {
    margin: 0.4rem 0 0;
    color: var(--muted);
    font-size: 1.1rem;
  }

  .decision {
    margin: 0.4rem 0 0;
    font-size: 1.1rem;
    color: var(--muted);

    &.allow {
      color: var(--ok);
    }

    &.deny {
      color: var(--warn);
    }
  }

  .name {
    flex: none;
    color: var(--dim);
  }

  &:hover .name {
    color: var(--text);
  }

  .block {
    max-height: 16rem;
    margin: 0.4rem 0 0;
    padding: 0.5rem;
    overflow-y: auto;
    color: var(--muted);
    font: 1.1rem/1.6 var(--mono);
    white-space: pre-wrap;
    word-break: break-word;
    background-color: var(--bar);
    border-radius: 0.5rem;
  }
}
</style>
