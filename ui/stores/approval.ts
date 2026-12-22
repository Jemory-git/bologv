/**
 * 审批挂起清单（渲染层缓存）。
 *
 * 事实源在主进程 approval 服务：挂起新增/结算经 IPC 推送全量快照，刷新后经
 * GET /api/approval/pending 补齐。这里只是 UI 镜像，不落盘；各会话的时间线内联卡
 * 用同一份 pending 集合判断「是否仍在等待裁决」或已失效。
 */

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getPendingApprovals } from '@ui/http'
import type { ApprovalRequest } from '../../shared/contracts/dto.ts'

export const useApprovalStore = defineStore('approval', () => {
  //states
  const pending = ref<ApprovalRequest[]>([])
  /** 是否已拿到过一次权威清单（GET 成功或收到推送）；未就绪时内联卡按旧行为保守展示。 */
  const ready = ref(false)
  /** 拉取与推送交错的代数：晚到的旧 GET 不得覆盖更新的推送快照。 */
  let version = 0

  //computed
  const pendingIds = computed(() => new Set(pending.value.map((request) => request.requestId)))

  //methods
  /** 拉取全量挂起清单（启动/刷新恢复）；若期间收到更新推送则丢弃本次结果。 */
  async function load(): Promise<string | null> {
    const started = version
    const [err, body] = await getPendingApprovals()
    if (err !== null || body.code !== 0) {
      return `加载挂起审批失败：${body.msg || err?.message || 'api error'}`
    }
    if (version !== started) return null
    version += 1
    pending.value = body.data?.requests ?? []
    ready.value = true
    return null
  }

  /** 接收主进程推送的全量挂起快照。 */
  function apply(requests: ApprovalRequest[]): void {
    version += 1
    pending.value = requests
    ready.value = true
  }

  //expose
  return { ready, pendingIds, load, apply }
})
