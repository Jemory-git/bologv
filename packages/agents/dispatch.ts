/**
 * 执行器委托插件：向 dispatch_agent 工具提供 AgentDispatchApi。
 *
 * 在独立子会话里运行目标 agent（平铺于 sessionsRoot，meta.parentId 关联父会话）。
 * 子会话继承父会话的项目，沙箱 / 暂存 / prompt 工作目录自动一致；
 * 嵌套深度恒为 1——子会话不能再委托。
 *
 * 与 handoff 的分工：handoff 是同一会话换 agent 接手，dispatch 是开子会话另起一轮；
 * 两者语义不同，dispatch 长期保留。当前只维持「任何 agent 都可被委托」的最小行为，
 * 不按 role 收窄目录；委托的形态会在后续迭代中改造。
 *
 * 服务依赖一律 inject + ctx.require；resolveModelRef 是非服务闭包，
 * 由组合根经 config 注入（agents 包不 import service/storage）。
 */

import { errorMessage } from '@pkg/errors'
import type { PluginObject } from '@pkg/cordis'
import {
  LOOP_REGISTRY_SERVICE_NAME,
  RUNS_SERVICE_NAME,
  type LoopRegistry,
  type RunStatus,
  type Runs,
} from '@pkg/loop'
import {
  SESSION_MANAGER_SERVICE_NAME,
  SESSION_PROJECT_SERVICE_NAME,
  type SessionManager,
  type SessionProjectService,
} from '@pkg/session'
import {
  AGENT_DISPATCH_SERVICE_NAME,
  type AgentDispatchApi,
  type DispatchResult,
  type ToolReport,
} from '@pkg/tools'
import { AGENT_REGISTRY_SERVICE_NAME, type AgentRegistry } from './types.ts'

export interface DispatchPluginConfig {
  /** 语言默认模型解析器：子会话与父会话共用同一份模型偏好。 */
  resolveModelRef?: () => Promise<string | undefined>
}

export const dispatchPlugin: PluginObject = {
  name: 'agent-dispatch',
  inject: [
    LOOP_REGISTRY_SERVICE_NAME,
    RUNS_SERVICE_NAME,
    AGENT_REGISTRY_SERVICE_NAME,
    SESSION_MANAGER_SERVICE_NAME,
    SESSION_PROJECT_SERVICE_NAME,
  ],
  apply(ctx, rawConfig) {
    const { resolveModelRef } = (rawConfig ?? {}) as DispatchPluginConfig
    if (resolveModelRef === undefined) {
      throw new Error('dispatch: 缺少必需的配置项 resolveModelRef')
    }
    const loops = ctx.require<LoopRegistry>(LOOP_REGISTRY_SERVICE_NAME)
    const runs = ctx.require<Runs>(RUNS_SERVICE_NAME)
    const agents = ctx.require<AgentRegistry>(AGENT_REGISTRY_SERVICE_NAME)
    const sessionManager = ctx.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
    const sessionProjects = ctx.require<SessionProjectService>(SESSION_PROJECT_SERVICE_NAME)

    ctx.provide<AgentDispatchApi>(AGENT_DISPATCH_SERVICE_NAME, {
      executors: () => agents.list().map(({ id, name, description }) => ({ id, name, description })),

      async dispatch({ agentId, task, parentSessionId, report, signal }): Promise<DispatchResult> {
        const runtime = agents.get(agentId)
        if (runtime === undefined) {
          return { ok: false, content: `未知的执行器：${agentId}`, childSessionId: null }
        }

        const { definition } = runtime
        // 嵌套深度恒为 1：执行器的子会话里不能再委托。

        if ((await sessionManager.getParentId(parentSessionId)) !== null) {
          return { ok: false, content: '子会话不能再委托执行器，请直接在本会话内完成任务。', childSessionId: null }
        }

        const modelRef = await resolveModelRef()
        if (modelRef === undefined) {
          return { ok: false, content: '没有可用的语言模型，无法委托执行器。', childSessionId: null }
        }

        // 子会话继承父会话的项目：沙箱、暂存与 prompt 工作目录自动一致。
        const projectId = await sessionManager.getProjectId(parentSessionId)
        const { id: childSessionId } = await sessionManager.create(agentId, projectId, { parentId: parentSessionId })
        await sessionManager.beginRun(childSessionId)

        // 子会话运行态转发为工具进度；取消桥：父会话取消 → 子会话取消。
        const offStatus = ctx.on('run/status', (status: RunStatus) => {
          if (status.sessionId !== childSessionId || status.phase === 'idle') return
          report(toToolReport(status))
        })
        const onAbort = (): void => {
          runs.abort(childSessionId)
        }
        signal?.addEventListener('abort', onAbort, { once: true })

        try {
          const loop = loops.get(definition.loopKind)
          if (loop === undefined) throw new Error(`执行器「${agentId}」使用的循环「${definition.loopKind}」未注册`)

          const project = await sessionProjects.projectOf(childSessionId)

          const outcome = await loop.run({ kind: 'user', text: task }, {
            sessionId: childSessionId,
            agentId: definition.id,
            modelRef,
            maxSteps: definition.maxSteps,
            buildSystemPrompt: (input) =>
              runtime.buildSystemPrompt({
                ...input,
                projectName: project.name,
                isDefaultProject: project.isDefault,
                workingDir: project.dir,
              }),
          })
          // 子循环被中止后照常返回停止通知；对父会话而言这是用户取消，不是委托结果。
          signal?.throwIfAborted()
          return { ok: true, content: outcome.content, childSessionId }
        } catch (error) {
          if (signal?.aborted === true) throw error
          return { ok: false, content: errorMessage(error), childSessionId }
        } finally {
          offStatus()
          signal?.removeEventListener('abort', onAbort)
          await sessionManager.finishRun(childSessionId)
        }
      },
    })
  },
}

/** 子会话运行态 → 工具进度：阶段 + 当前项作 detail，计划完成度作 progress。 */
function toToolReport(status: RunStatus): ToolReport {
  const plan = status.plan
  if (plan === undefined) {
    // 子会话（执行器）可能并行跑多个工具；向父会话转发为单条进度时取首个在跑工具作代表。
    const tool = status.tools[0]
    return {
      activity: 'dispatch',
      detail: status.phase === 'tool' ? (tool?.detail ?? tool?.uiName ?? '') : '思考中',
      ...(tool?.progress !== undefined ? { progress: tool.progress } : {}),
    }
  }
  const detail = plan.phase === 'planning'
    ? '规划中'
    : plan.phase === 'summarizing'
      ? '汇总中'
      : `执行第 ${plan.currentIndex ?? '?'} 项：${plan.currentTitle ?? ''}`
  return {
    activity: 'dispatch',
    detail,
    ...(plan.totalCount > 0
      ? { progress: { ratio: plan.doneCount / plan.totalCount, text: `${plan.doneCount}/${plan.totalCount} 项` } }
      : {}),
  }
}
