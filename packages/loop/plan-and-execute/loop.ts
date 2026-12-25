/**
 * plan-and-execute 通用循环：模型自主决定直接答复、调用工具或维护计划。
 *
 * 计划操作与移交都以 tool_call 发起：create_plan / start_plan_item / finish_plan_item
 * 是非终止动作，真实结果落盘后回灌；handoff 是唯一会终止本轮的动作。
 * 普通文本只结束本轮，不会隐式完成正在进行的计划项。计划状态完全由 JSONL 事件重放，
 * 因而后续轮次可以续接，不在循环实例里保存跨轮状态。
 *
 * PAE 的调用批次按顺序执行；ReAct 保留并行执行。二者共用审批、运行态、结果落盘、
 * 历史投影和移交结算链。maxSteps 是一次授权的请求数；最后一步的调用落盘后再暂停。
 */

import type { PluginObject } from '@pkg/cordis'
import {
  CHECKPOINT_SERVICE_NAME,
  SESSION_MANAGER_SERVICE_NAME,
  referenceWorkPath,
  projectPlans,
  replayPlan,
  type CheckpointService,
  type ReasoningMeta,
  type ReferenceMeta,
  type SessionEvent,
  type SessionManager,
  type SessionPayload,
} from '@pkg/session'
import { LLM_SERVICE_NAME } from '@pkg/models/language/types.ts'
import type { ChatMessage, LLMResult, LLMService } from '@pkg/models/language/types.ts'
import { TOOL_REGISTRY_SERVICE_NAME, type ToolRegistry } from '@pkg/tools'
import { APPROVAL_SERVICE_NAME, type ApprovalService } from '@pkg/approval/types.ts'
import {
  LOOP_REGISTRY_SERVICE_NAME,
  PAE_LOOP_KIND,
  RUN_PAUSED_NOTICE,
  RUNS_SERVICE_NAME,
  type Callable,
  type ImageEmbedResolver,
  type LoopRegistry,
  type PlanProgress,
  type PromptPlanContext,
  type Runs,
} from '../types.ts'
import { executeCallBatch } from '../execution.ts'
import { toChatMessages } from '../projection.ts'
import { countProgress } from './plan.ts'
import { createPlanActions } from './actions.ts'

export const paeLoopPlugin: PluginObject = {
  name: 'pae-loop',
  inject: [LLM_SERVICE_NAME, TOOL_REGISTRY_SERVICE_NAME, SESSION_MANAGER_SERVICE_NAME, CHECKPOINT_SERVICE_NAME, LOOP_REGISTRY_SERVICE_NAME, RUNS_SERVICE_NAME, APPROVAL_SERVICE_NAME],
  apply(ctx, config) {
    const llmService = ctx.require<LLMService>(LLM_SERVICE_NAME)
    const toolRegistry = ctx.require<ToolRegistry>(TOOL_REGISTRY_SERVICE_NAME)
    const sessionManager = ctx.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
    const checkpoint = ctx.require<CheckpointService>(CHECKPOINT_SERVICE_NAME)
    const loops = ctx.require<LoopRegistry>(LOOP_REGISTRY_SERVICE_NAME)
    const runs = ctx.require<Runs>(RUNS_SERVICE_NAME)
    const approval = ctx.require<ApprovalService>(APPROVAL_SERVICE_NAME)
    const resolveImageEmbeds = config?.resolveImageEmbeds as ImageEmbedResolver | undefined

    ctx.effect(loops.register(PAE_LOOP_KIND, {
      async run(input, context) {
        const { sessionId, agentId, modelRef, maxSteps, buildSystemPrompt, actions = [] } = context
        const logs = sessionManager.modelCallLogs(sessionId)
        const session = sessionManager.sessionOf(sessionId)
        const turn = (session.events().at(-1)?.turn ?? 0) + 1
        const record = (payload: SessionPayload): void => {
          session.append({ turn, ...payload })
        }

        if (input.kind === 'resume') {
          record({ type: 'run/resumed' })
        } else if (input.kind === 'handoff') {
          record({
            type: 'agent/handoff',
            from: input.from,
            to: input.to,
            ...(input.reason !== undefined ? { reason: input.reason } : {}),
          })
        } else {
          const references = input.references ?? []
          record({ type: 'user/message', text: input.text, ...(references.length > 0 ? { references: [...references] } : {}) })
        }

        // 新消息也属于一次继续授权：若上轮暂停了计划项，本轮一并恢复其 running 状态。
        resumePausedPlanItems(session.events(), record)

        const tools = await toolRegistry.forSession(sessionId)
        const allTools = tools.list()
        const imageEmbeds = await resolveImageEmbeds?.(collectReferences(session.events()), modelRef) ?? new Map()
        const runHandle = runs.begin({ sessionId: session.id, turn })

        let currentStep = 1
        let currentReasoning: ReasoningMeta | undefined
        const planActions = createPlanActions({
          session,
          record,
          step: () => currentStep,
          reasoning: () => currentReasoning,
        })
        const callable: Callable[] = [...allTools, ...planActions, ...actions]
        const sentNames = new Set(callable.map((item) => item.name))
        const allActions = [...planActions, ...actions]

        const saveReasoning = async (step: number, text: string | undefined): Promise<ReasoningMeta | undefined> => {
          if (text === undefined || text.trim() === '') return undefined
          try {
            return await sessionManager.saveReasoning(session, turn, step, text)
          } catch (error) {
            console.warn('[pae-loop] 思考记录保存失败：', error)
            return undefined
          }
        }

        try {
          for (let step = 1; step <= maxSteps; step += 1) {
            currentStep = step
            currentReasoning = undefined
            runHandle.signal.throwIfAborted()
            await checkpoint.commit(session, 'request-context')

            const events = session.events()
            const remainingSteps = maxSteps - step + 1
            const snapshot = planSnapshot(events)
            const history = toChatMessages(events, imageEmbeds)
            const prompt = buildSystemPrompt?.({
              callable,
              catalog: allTools,
              maxSteps,
              remainingSteps,
              ...(snapshot !== undefined ? { plan: snapshot.prompt } : {}),
            })
            const messages: ChatMessage[] = prompt === undefined
              ? history
              : [{ role: 'system', content: `${prompt.static}\n\n${prompt.dynamic}` }, ...history]
            const planPatch = snapshot === undefined ? {} : { plan: snapshot.status }
            runHandle.update(step, { phase: 'thinking', ...planPatch })

            const result: LLMResult = await llmService.chat({
              messages,
              tools: callable.map((item) => ({
                name: item.name,
                description: item.description,
                parameters: item.parameters,
              })),
              toolChoice: 'auto',
              modelRef,
              signal: runHandle.signal,
              logs,
            })

            currentReasoning = await saveReasoning(step, result.reasoning)
            if (result.kind === 'text') {
              record({
                step,
                type: 'assistant/message',
                text: result.text,
                textRole: 'answer',
                ...(currentReasoning !== undefined ? { reasoning: currentReasoning } : {}),
                ...(result.providerState !== undefined ? { providerState: result.providerState } : {}),
              })
              await checkpoint.commit(session, 'turn-finished')
              return { kind: 'done', content: result.text }
            }

            const preamble = result.text ?? ''
            if (preamble !== '' || result.providerState !== undefined || currentReasoning !== undefined) {
              record({
                step,
                type: 'assistant/message',
                text: preamble,
                textRole: 'process',
                ...(currentReasoning !== undefined ? { reasoning: currentReasoning } : {}),
                ...(result.providerState !== undefined ? { providerState: result.providerState } : {}),
              })
            }

            const handoff = await executeCallBatch(result.calls, {
              session,
              agentId,
              step,
              tools: allTools,
              actions: allActions,
              sentNames,
              record,
              runHandle,
              approval,
              checkpoint,
              ...planPatch,
            }, 'serial')
            if (handoff !== null) return handoff
            if (step === maxSteps) {
              pauseRunningPlanItem(session.events(), record)
              record({ step, type: 'run/paused', text: RUN_PAUSED_NOTICE })
              await checkpoint.commit(session, 'turn-finished')
              return { kind: 'paused', content: RUN_PAUSED_NOTICE }
            }
          }

          throw new Error('plan-and-execute: maxSteps 必须 >= 1，循环未执行')
        } catch (error) {
          if (!runHandle.signal.aborted) throw error
          const text = '已停止本轮任务。'
          record({ step: currentStep, type: 'run/aborted', reason: 'user-abort', text })
          await checkpoint.commit(session, 'turn-finished')
          return { kind: 'done', content: text }
        } finally {
          runHandle.end()
        }
      },
    }))
  },
}

// —— 辅助 ——

interface PlanSnapshot {
  prompt: PromptPlanContext
  status: PlanProgress
}

/** 每个请求都从日志重放最新计划；运行态只是这份事实的瞬时投影。 */
function planSnapshot(events: readonly SessionEvent[]): PlanSnapshot | undefined {
  const state = replayPlan(events)
  if (state === null) return undefined
  const current = state.items.find((item) => item.status === 'running')
  const currentIndex = current === undefined ? -1 : state.items.findIndex((item) => item.id === current.id)
  const { done, total } = countProgress(state)
  const status: PlanProgress = {
    planId: state.id,
    doneCount: done,
    totalCount: total,
    ...(current !== undefined && currentIndex >= 0 ? {
      currentIndex: currentIndex + 1,
      currentItemId: current.id,
      currentTitle: current.title,
    } : {}),
  }
  return {
    status,
    prompt: {
      ...status,
      ...(current !== undefined ? { currentGoal: current.goal } : {}),
    },
  }
}

function pauseRunningPlanItem(
  events: readonly SessionEvent[],
  record: (payload: SessionPayload) => void,
): void {
  const running = projectPlans(events).plans
    .flatMap((plan) => plan.items.map((item) => ({ planId: plan.id, item })))
    .find((entry) => entry.item.status === 'running')
  if (running !== undefined) {
    record({ type: 'plan/item-paused', planId: running.planId, itemId: running.item.id })
  }
}

function resumePausedPlanItems(
  events: readonly SessionEvent[],
  record: (payload: SessionPayload) => void,
): void {
  const paused = projectPlans(events).plans.flatMap((plan) =>
    plan.items.filter((item) => item.status === 'paused').map((item) => ({ planId: plan.id, itemId: item.id })),
  )
  for (const item of paused) record({ type: 'plan/item-resumed', ...item })
}

function collectReferences(events: readonly SessionEvent[]): ReferenceMeta[] {
  const seen = new Set<string>()
  const references: ReferenceMeta[] = []
  for (const event of events) {
    if (event.type !== 'user/message' || event.references === undefined) continue
    for (const reference of event.references) {
      const workPath = referenceWorkPath(reference)
      if (seen.has(workPath)) continue
      seen.add(workPath)
      references.push(reference)
    }
  }
  return references
}
