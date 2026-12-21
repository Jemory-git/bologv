<script setup lang="ts">
/**
 * 全局审批提示：挂载在应用层，不随会话切换销毁。
 *
 * 数据来自 approval store（主进程挂起清单的镜像）；每条请求保留所属会话，
 * 裁决走同一 requestId 接口，批准/拒绝后由主进程写回发起命令的会话日志。
 */
import { ref } from 'vue'
import { useApprovalStore } from '@ui/stores/approval.ts'
import { useSessionsStore } from '@ui/stores/sessions.ts'

import type { ApprovalDecision, ApprovalRequest, ApprovalScope } from '../../../shared/contracts/dto.ts'

//states
const approvals = useApprovalStore()
const sessions = useSessionsStore()
const busyIds = ref<ReadonlySet<string>>(new Set())
const errors = ref<Record<string, string | undefined>>({})

//methods
function sessionTitle(sessionId: string): string {
  return sessions.items.find((item) => item.id === sessionId)?.title ?? '未知会话'
}

function hasSession(sessionId: string): boolean {
  return sessions.items.some((item) => item.id === sessionId)
}

function isBusy(requestId: string): boolean {
  return busyIds.value.has(requestId)
}

function errorOf(requestId: string): string | undefined {
  return errors.value[requestId]
}

function setBusy(requestId: string, busy: boolean): void {
  const next = new Set(busyIds.value)
  if (busy) next.add(requestId)
  else next.delete(requestId)
  busyIds.value = next
}

function argsText(request: ApprovalRequest): string {
  return JSON.stringify(request.args, null, 2)
}

function sessionAllowLabel(request: ApprovalRequest): string {
  return request.name === 'network' ? '本会话总是允许该域名' : '本会话总是允许'
}

async function openSession(sessionId: string): Promise<void> {
  if (hasSession(sessionId)) await sessions.select(sessionId)
}

async function decide(
  request: ApprovalRequest,
  decision: ApprovalDecision,
  scope: ApprovalScope,
): Promise<void> {
  const requestId = request.requestId
  if (isBusy(requestId)) return
  setBusy(requestId, true)
  errors.value = { ...errors.value, [requestId]: undefined }
  const error = await approvals.decide(requestId, decision, scope)
  if (error !== null) errors.value = { ...errors.value, [requestId]: error }
  setBusy(requestId, false)
}
</script>

<template>
  <aside v-if="approvals.pending.length > 0" class="approval-prompt" aria-label="待审批操作">
    <div v-for="request in approvals.pending" :key="request.requestId" class="card">
      <header class="head">
        <span class="kind">{{ request.uiName || request.name }}</span>
        <button v-if="hasSession(request.sessionId)" type="button" class="session link"
          :title="`切换到会话：${sessionTitle(request.sessionId)}`" @click="openSession(request.sessionId)">
          {{ sessionTitle(request.sessionId) }}
        </button>
        <span v-else class="session">{{ sessionTitle(request.sessionId) }}</span>
      </header>
      <p class="risk">{{ request.risk }}</p>
      <details class="args">
        <summary>查看参数</summary>
        <pre>{{ argsText(request) }}</pre>
      </details>
      <div class="actions">
        <button type="button" class="btn allow" :disabled="isBusy(request.requestId)"
          @click="decide(request, 'allow', 'once')">
          允许一次
        </button>
        <button type="button" class="btn" :disabled="isBusy(request.requestId)"
          @click="decide(request, 'allow', 'session')">
          {{ sessionAllowLabel(request) }}
        </button>
        <button type="button" class="btn deny" :disabled="isBusy(request.requestId)"
          @click="decide(request, 'deny', 'once')">
          拒绝
        </button>
      </div>
      <p v-if="errorOf(request.requestId) !== undefined" class="error">{{ errorOf(request.requestId) }}</p>
    </div>
  </aside>
</template>

<style scoped lang="scss">
.approval-prompt {
  position: fixed;
  top: calc(var(--titlebar-height) + 1.2rem);
  right: 1.6rem;
  z-index: 800;
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  width: 38rem;
  max-width: calc(100vw - 3.2rem);
  max-height: calc(100vh - var(--titlebar-height) - var(--statusbar-height) - 2.4rem);
  overflow-y: auto;

  .card {
    padding: 1rem;
    border: 0.1rem solid var(--warn-line);
    border-radius: 0.8rem;
    background: var(--panel);
    box-shadow: 0 0.8rem 2.4rem rgba(0, 0, 0, 0.32);
  }

  .head {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    margin-bottom: 0.6rem;

    .kind {
      flex: none;
      color: var(--warn);
      font-size: 1.2rem;
      font-weight: 600;
    }

    .session {
      min-width: 0;
      margin-left: auto;
      overflow: hidden;
      color: var(--muted);
      font-size: 1.1rem;
      text-overflow: ellipsis;
      white-space: nowrap;

      &.link {
        border: none;
        background: transparent;
        cursor: pointer;
        text-decoration: underline;

        &:hover {
          color: var(--text);
        }
      }
    }
  }

  .risk {
    margin: 0 0 0.6rem;
    color: var(--text);
    font-size: 1.2rem;
    line-height: 1.6;
  }

  .args {
    margin-bottom: 0.8rem;

    summary {
      color: var(--muted);
      font-size: 1.1rem;
      cursor: pointer;
      user-select: none;
    }

    pre {
      max-height: 14rem;
      margin: 0.4rem 0 0;
      padding: 0.5rem;
      overflow: auto;
      color: var(--muted);
      font: 1.1rem/1.6 var(--mono);
      white-space: pre-wrap;
      word-break: break-word;
      background: var(--bar);
      border-radius: 0.5rem;
    }
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;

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
  }

  .error {
    margin: 0.6rem 0 0;
    color: var(--fail);
    font-size: 1.1rem;
  }
}
</style>
