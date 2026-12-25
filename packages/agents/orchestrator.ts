/**
 * 运行编排：一次用户请求可能跨越多个 agent。
 *
 * 每轮从事件日志解析「当前是谁」，按它的 loopKind 取循环；循环返回 handoff 时
 * 立刻以接手指开启下一轮（新 turn），直到某轮完成、预算暂停或达到跳数上限。
 *
 * 为什么需要这一层：路由只该知道「发起一次运行」，不该知道选哪个 agent、哪个循环、
 * 移交后怎么续跑。把这些集中在这里，chat 与 dispatch 就都只剩一次调用。
 */

import type { PluginObject } from '@pkg/cordis'
import {
  LOOP_REGISTRY_SERVICE_NAME,
  type AgentInput,
  type LoopOutcome,
  type LoopRegistry,
} from '@pkg/loop'
import {
  SESSION_MANAGER_SERVICE_NAME,
  SESSION_PROJECT_SERVICE_NAME,
  type SessionManager,
  type SessionProjectService,
} from '@pkg/session'
import { createHandoffAction } from './handoff.ts'
import { AGENT_REGISTRY_SERVICE_NAME, type AgentRegistry } from './types.ts'

/** 一次运行内允许的移交跳数上限：防止 A→B→A 无限消耗（每轮都是一整份请求预算）。 */
const MAX_HANDOFF_HOPS = 3

export const RUN_ORCHESTRATOR_SERVICE_NAME = 'runOrchestrator'

/** 编排服务契约：跑到最终答复或预算暂停；移交由内部接力，不暴露给路由。 */
export interface RunOrchestrator {
  run(input: { sessionId: string; modelRef: string; input: AgentInput }): Promise<Exclude<LoopOutcome, { kind: 'handoff' }>>
}

export const orchestratorPlugin: PluginObject = {
  name: 'run-orchestrator',
  inject: [
    LOOP_REGISTRY_SERVICE_NAME,
    AGENT_REGISTRY_SERVICE_NAME,
    SESSION_MANAGER_SERVICE_NAME,
    SESSION_PROJECT_SERVICE_NAME,
  ],
  apply(ctx) {
    const loops = ctx.require<LoopRegistry>(LOOP_REGISTRY_SERVICE_NAME)
    const agents = ctx.require<AgentRegistry>(AGENT_REGISTRY_SERVICE_NAME)
    const sessionManager = ctx.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
    const sessionProjects = ctx.require<SessionProjectService>(SESSION_PROJECT_SERVICE_NAME)

    ctx.provide<RunOrchestrator>(RUN_ORCHESTRATOR_SERVICE_NAME, {
      async run({ sessionId, modelRef, input }) {
        // 起点从日志取（上一次请求留下的移交），之后由本循环内联推进——
        // 接手轮的事件要等该轮开头才写日志，回查会读到上一个 agent。
        let agentId = await sessionManager.currentAgentId(sessionId)
        let current = input

        for (let hop = 0; hop <= MAX_HANDOFF_HOPS; hop += 1) {
          const agent = agents.get(agentId)
          if (agent === undefined) throw new Error(`会话「${sessionId}」绑定的 agent「${agentId}」未注册`)
          const loop = loops.get(agent.definition.loopKind)
          if (loop === undefined) {
            throw new Error(`agent「${agentId}」使用的循环「${agent.definition.loopKind}」未注册`)
          }

          const project = await sessionProjects.projectOf(sessionId)
          // 子会话（dispatch 产生）不提供移交：嵌套会让「移交链」出现两种含义。
          const actions = (await sessionManager.getParentId(sessionId)) !== null
            ? undefined
            : createHandoffAction({ currentAgentId: agentId, agents: agents.list() })

          const outcome = await loop.run(current, {
            sessionId,
            agentId,
            modelRef,
            maxSteps: agent.definition.maxSteps,
            actions: actions === undefined ? undefined : [actions],
            buildSystemPrompt: (promptInput) =>
              agent.buildSystemPrompt({
                ...promptInput,
                projectName: project.name,
                isDefaultProject: project.isDefault,
                workingDir: project.dir,
              }),
          })

          if (outcome.kind !== 'handoff') return outcome
          current = {
            kind: 'handoff',
            from: agentId,
            to: outcome.to,
            ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
          }
          agentId = outcome.to
        }
        throw new Error(`移交次数超过上限（${MAX_HANDOFF_HOPS}），本轮已终止`)
      },
    })
  },
}
