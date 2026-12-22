<script setup lang="ts">
/**
 * 挂起审批卡：展示风险与保护上下文，并把裁决提交到当前 requestId。
 * 每张卡独立持有提交中/失败状态，同一次调用有多张卡时互不禁用、错误不串卡。
 */
import { computed, ref } from 'vue'
import { decideApproval } from '@ui/http'
import type { ApprovalView } from './projection.ts'

//states
const props = defineProps<{ approval: ApprovalView }>()

/** 裁决提交中：禁用按钮防重复点击。 */
const deciding = ref(false)
/** 裁决失败原因（如请求已结算 409）；就地展示，不静默成功。 */
const decideError = ref<string | null>(null)

//computed
/** 送审时刻的保护上下文（旧记录无快照则不展示）。 */
const protectionLabel = computed<string | null>(() => {
  const protection = props.approval.protection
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
})

//methods
/** 提交裁决；服务端确认成功后等 decided 事件回流改写卡片，失败就地提示。 */
async function decide(decision: 'allow' | 'deny', scope: 'once' | 'session'): Promise<void> {
  if (deciding.value) return
  deciding.value = true
  decideError.value = null
  const [err, body] = await decideApproval(props.approval.requestId, decision, scope)
  deciding.value = false
  if (err !== null || body.code !== 0) {
    decideError.value = body.msg || err?.message || '裁决提交失败'
  }
}
</script>

<template>
  <div class="approval">
    <p class="risk">{{ approval.risk }}</p>
    <p v-if="protectionLabel !== null" class="protection">{{ protectionLabel }}</p>
    <div class="actions">
      <button type="button" class="btn allow" :disabled="deciding" @click="decide('allow', 'once')">
        允许一次
      </button>
      <button type="button" class="btn" :disabled="deciding" @click="decide('allow', 'session')">
        本会话总是允许
      </button>
      <button type="button" class="btn deny" :disabled="deciding" @click="decide('deny', 'once')">
        拒绝
      </button>
    </div>
    <p v-if="decideError" class="decide-error">{{ decideError }}</p>
  </div>
</template>

<style scoped lang="scss">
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
</style>
