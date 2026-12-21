<script setup lang="ts">
/**
 * 工具调用行：过程块内的紧凑单行记录。
 * 默认只占一行（状态点 + 工具名），点击展开参数与结果；
 * 状态点用颜色区分执行中、成功与失败。
 * 出现时的默认展开态由「观察工具调用」开关决定：开启则新行先展开、拿到结果即收起；
 * 关闭则新行默认收起。切换开关只影响此后出现的调用行，不回填已渲染的存量行。
 */
import { computed, ref, watch } from 'vue'
import Collapsible from './Collapsible.vue'
import { decideApproval } from '@ui/http'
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

/** 裁决提交中：禁用按钮防重复点击。 */
const deciding = ref(false)
/** 裁决失败原因（如请求已结算 409）；就地展示，不静默成功。 */
const decideError = ref<string | null>(null)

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
  if (props.pair.result === undefined) return 'call'
  return props.pair.result.ok ? 'ok' : 'fail'
})

const args = computed(() => JSON.stringify(props.pair.call.args, null, 2))

/** 送审时刻的保护上下文（旧记录无快照则不展示）。 */
function protectionLabel(approval: ApprovalView): string | null {
  const protection = approval.protection
  if (protection === undefined) return null
  const level =
    protection.sandboxLevel === 'active'
      ? '沙箱强制生效'
      : protection.sandboxLevel === 'degraded'
        ? '沙箱降级，审批兜底'
        : protection.sandboxLevel === 'initializing'
          ? '沙箱初始化中，审批兜底'
          : '沙箱已关闭'
  return `${level} · 策略：${protection.policy === 'auto' ? '自动放行' : '危险项送审'}`
}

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

//methods
/** 提交裁决（按各自 requestId）；服务端确认成功后等 decided 事件回流改写卡片，失败就地提示。 */
async function decide(approval: ApprovalView, decision: 'allow' | 'deny', scope: 'once' | 'session'): Promise<void> {
  if (deciding.value) return
  deciding.value = true
  decideError.value = null
  const [err, body] = await decideApproval(approval.requestId, decision, scope)
  deciding.value = false
  if (err !== null || body.code !== 0) {
    decideError.value = body.msg || err?.message || '裁决提交失败'
  }
}

//hooks
/** 拿到结果即收起自己：开关只决定新行出现时是否先展开。 */
watch(
  () => props.pair.result,
  (result) => {
    if (result !== undefined) expanded.value = false
  },
)

/** 审批请求到达即展开：风险与按钮必须直接可见，不能藏在收起态里。
 *  只在待裁决时展开——投影每次事件都重建 pair，已裁决的存量行不该被反复展开。 */
watch(pendingApprovals, (approvals) => {
  if (approvals.length > 0) expanded.value = true
})
</script>

<template>
  <Collapsible class="tool-call" :class="status" v-model:open="expanded" :chevron="false">
    <template #summary>
      <span class="dot" aria-hidden="true" />
      <span class="name" :title="pair.call.name">{{ uiName }}</span>
      <span v-if="awaiting" class="awaiting-tag">等待审批</span>
    </template>
    <!-- 审批卡：同一次调用可有多张（危险工具卡 + 陌生域网络卡），逐张展示风险与裁决按钮。 -->
    <div v-for="approval in pendingApprovals" :key="approval.requestId" class="approval">
      <p class="risk">{{ approval.risk }}</p>
      <p v-if="protectionLabel(approval) !== null" class="protection">{{ protectionLabel(approval) }}</p>
      <div class="actions">
        <button type="button" class="btn allow" :disabled="deciding" @click="decide(approval, 'allow', 'once')">
          允许一次
        </button>
        <button type="button" class="btn" :disabled="deciding" @click="decide(approval, 'allow', 'session')">
          本会话总是允许
        </button>
        <button type="button" class="btn deny" :disabled="deciding" @click="decide(approval, 'deny', 'once')">
          拒绝
        </button>
      </div>
      <p v-if="decideError" class="decide-error">{{ decideError }}</p>
    </div>
    <p v-for="approval in staleApprovals" :key="approval.requestId" class="stale">
      审批请求已失效（对应运行已结束）。
    </p>
    <template v-for="approval in pair.approvals" :key="approval.requestId">
      <p v-if="decisionLabel(approval) !== null" class="decision" :class="approval.decision">
        {{ decisionLabel(approval) }}
      </p>
    </template>
    <pre v-if="args !== '{}'" class="block thin-bar">{{ args }}</pre>
    <pre v-if="pair.result !== undefined" class="block thin-bar">{{ pair.result.content }}</pre>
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
  }

  &.fail .dot {
    background: var(--fail);
  }

  .awaiting-tag {
    flex: none;
    color: var(--warn);
    font-size: 1rem;
  }

  .approval {
    margin: 0.4rem 0 0;
    padding: 0.8rem;
    border: 0.1rem solid var(--warn-line);
    border-radius: 0.5rem;
    background: var(--warn-soft);

    .risk {
      margin: 0 0 0.6rem;
      color: var(--text);
      font-size: 1.2rem;
      line-height: 1.6;
    }

    .protection {
      margin: -0.2rem 0 0.6rem;
      color: var(--muted);
      font-size: 1.1rem;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.6rem;
    }

    .btn {
      padding: 0.4rem 1rem;
      border: 0.1rem solid var(--line);
      border-radius: 0.5rem;
      background: var(--panel-2);
      color: var(--text);
      font-size: 1.2rem;
      cursor: pointer;

      &:hover:not(:disabled) {
        color: var(--text-strong);
        border-color: var(--muted);
      }

      &:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      &.allow {
        border-color: var(--accent-line);
        color: var(--accent);
      }

      &.deny {
        color: var(--fail);
      }
    }

    .decide-error {
      margin: 0.6rem 0 0;
      color: var(--fail);
      font-size: 1.1rem;
    }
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
      color: var(--fail);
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
