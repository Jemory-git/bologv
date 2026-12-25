/**
 * plan-and-execute 循环：先规划 → 逐项执行 → 最后汇总。
 *
 * 与 ReAct 的本质区别：**过程细节不进主上下文**。规划与汇总阶段只看到目标 + 各项结论，
 * 执行项只带本项 goal + 前置结论 + 本项内部的工具往返。三段是三次独立的模型请求组，
 * 但共享同一份事件日志——PAE 的优势全部来自投影层对日志的切片，而不是内存里存了什么。
 *
 * 预算分配：规划 1 步、汇总 1 步，剩余分给执行项。每项子预算 = 剩余执行预算在剩余可执行项
 * 之间均分（向上取整、保底 1）：早完成的项让出份额，最后一项独占剩余，全局预算不闲置、
 * 也不会因固定封顶把需要多步的项提前判失败。全局 step 跨项单调递增（保持 (turn, step) 唯一）。
 *
 * 禁工具的回合（规划、汇总）不靠「tools 置空」——那只是没有工具可选，
 * 模型仍可能把调用写进正文。改由两层同源约束：API 侧 tool_choice:'none'
 * 硬拦截（tools 仍全量下发以保证合法），prompt 侧 callable 置空保持诚实声明。
 * 项内最后一个子步（预算耗尽）相反：照常提供工具，模型仍发起调用时由循环拒执行并判项失败——
 * 任务做到一半时禁工具，会把模型的调用意图挤进正文（各家原生调用标记，如 DeepSeek 的 DSML），
 * decode 层只能当纯文本，项会被误判完成。
 *
 * 串行版本：dependencies 退化到线性（每项依赖上一项完成），但 computeReady 已预留数组返回，
 * 未来并行演进时同一套状态机不用改。死锁检测兜底防止循环依赖。
 *
 * 本插件向 LoopRegistry 注册 'plan-and-execute'，不 provide 同名服务。
 */

import { errorMessage } from '@pkg/errors'
import type { PluginObject } from '@pkg/cordis'
import {
  CHECKPOINT_SERVICE_NAME,
  SESSION_MANAGER_SERVICE_NAME,
  referenceWorkPath,
  replayPlan,
  type CheckpointService,
  type ProtectionSnapshot,
  type ReasoningMeta,
  type ReferenceMeta,
  type SessionEvent,
  type SessionManager,
  type SessionPayload,
} from '@pkg/session'
import { LLM_SERVICE_NAME } from '@pkg/models/language/types.ts'
import type { ChatMessage, LLMResult, LLMService } from '@pkg/models/language/types.ts'
import type { ImageEmbedResolver } from '../types.ts'
import { TOOL_REGISTRY_SERVICE_NAME, createApprovalWait, type Tool, type ToolExecution, type ToolRegistry } from '@pkg/tools'
import { APPROVAL_DENIED_NOTICE, APPROVAL_SERVICE_NAME, type ApprovalService } from '@pkg/approval/types.ts'
import {
  LOOP_REGISTRY_SERVICE_NAME,
  PAE_LOOP_KIND,
  RUNS_SERVICE_NAME,
  type ImageEmbedParts,
  type LoopRegistry,
  type Runs,
} from '../types.ts'
import { createToolReporter } from '../report.ts'
import {
  computeReady,
  countProgress,
  planBlockCause,
  type PlanState,
} from './plan.ts'
import {
  planExecutingMessages,
  planPlanningMessages,
  planSummarizingMessages,
} from './projection.ts'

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
    // 窄审批门：危险调用在执行前送审；普通调用零打扰直通。
    const approval = ctx.require<ApprovalService>(APPROVAL_SERVICE_NAME)
    const resolveImageEmbeds = config?.resolveImageEmbeds as ImageEmbedResolver | undefined

    ctx.effect(loops.register(PAE_LOOP_KIND, {
      async run(input, context) {
        const { sessionId, agentId, modelRef, maxSteps, buildSystemPrompt } = context
        // 本会话的模型日志：规划/执行/汇总三段的 HTTP 调用写 http.log，body/解码结果写 model.log。
        const logs = sessionManager.modelCallLogs(sessionId)
        if (maxSteps < 3) {
          // 规划 1 + 执行最少 1 + 汇总 1 = 3 起步。
          throw new Error('plan-and-execute 要求 maxSteps >= 3（规划 + 至少执行 1 项 + 汇总）')
        }

        const session = sessionManager.sessionOf(sessionId)
        const turn = (session.events().at(-1)?.turn ?? 0) + 1
        const planId = `plan-${turn}`
        const record = (payload: SessionPayload): void => {
          session.append({ turn, ...payload })
        }

        // 轮开场：用户发言，或从另一个 agent 接手。接手指不伪造用户消息。
        if (input.kind === 'handoff') {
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

        const tools = await toolRegistry.forSession(sessionId)
        const allTools = tools.list()
        const imageEmbeds = await resolveImageEmbeds?.(collectReferences(session.events()), modelRef) ?? new Map()

        const saveReasoning = async (step: number, text: string | undefined): Promise<ReasoningMeta | undefined> => {
          if (text === undefined || text.trim() === '') return undefined
          try {
            return await sessionManager.saveReasoning(session, turn, step, text)
          } catch (error) {
            console.warn('[pae-loop] 思考记录保存失败：', error)
            return undefined
          }
        }

        const runHandle = runs.begin({ sessionId: session.id, turn })

        // API 工具参数：PAE 无发现机制，allTools 恒为可下发全集（非空，保证 tool_choice 合法）；
        // 禁工具的回合（规划、汇总）靠 tool_choice:'none' 在采样侧硬约束，而不是把 tools 置空——
        // 置空只是「没有工具可选」，模型仍可能把调用写进正文。项末子步不禁工具，见执行段注释。
        const apiToolSpecs = allTools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }))
        const toolArgs = (forbidden: boolean): { tools: typeof apiToolSpecs; toolChoice: 'none' | 'auto' } => ({
          tools: apiToolSpecs,
          toolChoice: forbidden ? 'none' : 'auto',
        })

        let globalStep = 0

        // ============ 阶段 1：规划（1 次请求，无工具） ============
        try {
          runHandle.signal.throwIfAborted()
          await checkpoint.commit(session, 'request-context')
          globalStep = ++globalStep

          runHandle.update(globalStep, {
            phase: 'thinking',
            plan: { phase: 'planning', doneCount: 0, totalCount: 0 },
          })

          const planningPrompt = buildSystemPrompt?.({
            callable: [],
            catalog: allTools,
            maxSteps,
            remainingSteps: maxSteps - globalStep + 1,
            plan: { phase: 'planning', totalItems: 0, currentIndex: 0 },
          })

          const planningMessages = planPlanningMessages(session.events(), turn, imageEmbeds)
          const planningChatMessages = [
            ...(planningPrompt ? [{ role: 'system', content: `${planningPrompt.static}\n\n${planningPrompt.dynamic}` } as ChatMessage] : []),
            ...planningMessages,
          ]

          const planResult: LLMResult = await llmService.chat({
            messages: planningChatMessages,
            ...toolArgs(true),
            modelRef,
            signal: runHandle.signal,
            logs,
          })

          const planItems = parsePlanItems(planResult)
          if (planItems.length === 0) {
            // 空计划 = 协议违约：规划请求 tool_choice:'none' 硬禁工具，prompt 要求只输出 JSON 计划。
            // 执行器只为多步任务被委托，没有「直接答复」的逃生门——宁可让本轮失败，不冒充答复。
            // 先落盘用户消息与规划阶段事件，再让本轮失败。
            await checkpoint.commit(session, 'turn-finished')
            throw new Error(
              planResult.kind !== 'text'
                ? 'plan-and-execute 规划阶段返回了工具调用（tool_choice:none 未生效）'
                : 'plan-and-execute 规划阶段没有产出有效的 JSON 计划',
            )
          }

          const planningReasoning = await saveReasoning(globalStep, planResult.reasoning)
          record({
            type: 'plan/created',
            planId,
            step: globalStep,
            items: planItems,
            ...(planningReasoning !== undefined ? { reasoning: planningReasoning } : {}),
          })
          await checkpoint.commit(session, 'plan-created')

          // ============ 阶段 2：逐项执行 ============
          const totalBudgetForExecution = maxSteps - 2 // 规划 + 汇总
          let executionStepsUsed = 0
          let itemIndex = 0

          while (true) {
            runHandle.signal.throwIfAborted()

            const state = replayPlan(session.events(), planId)
            if (!state || state.aborted !== null) break
            const blockCause = planBlockCause(state)
            if (blockCause) {
              record({
                type: 'plan/aborted',
                planId,
                reason: blockCause,
                text: blockCause === 'dependency-failed'
                  ? '前置项失败，依赖它的后续项无法继续执行。'
                  : '计划存在循环依赖，无法继续执行。',
              })
              break
            }

            const ready = computeReady(state)
            if (ready.length === 0) break // 全部完成

            const currentItem = ready[0]!
            itemIndex++

            // 全局预算检查：至少留 1 步给汇总
            const remaining = maxSteps - globalStep - 1
            if (remaining <= 0) {
              record({ type: 'plan/aborted', planId, reason: 'budget-exhausted', text: '预算耗尽，剩余步骤跳过，将直接汇总。' })
              break
            }

            // 开始该项
            record({ type: 'plan/item-started', planId, itemId: currentItem.id })
            const { done, total } = countProgress(state)
            runHandle.update(globalStep, {
              phase: 'thinking',
              plan: {
                phase: 'executing',
                currentIndex: itemIndex,
                currentItemId: currentItem.id,
                currentTitle: currentItem.title,
                doneCount: done,
                totalCount: total,
              },
            })

            // --- 项内子循环 ---
            // 子预算：剩余执行预算在剩余可执行项之间均分（向上取整、保底 1）。
            // 不用固定封顶：maxSteps 大、项数少时固定值会让预算闲置，并把需要多步的项提前判失败；
            // 「按剩余项数切分」本身就保证了单长项吃不光别人的份额，且早完成项的余量会流给后续项。
            const remainingItems = Math.max(1, state.items.filter((it) => it.status !== 'done' && it.status !== 'failed').length)
            const subBudget = Math.max(1, Math.ceil(remaining / remainingItems))
            let itemDone = false
            let itemSteps = 0
            let itemConclusion: string | undefined

            while (!itemDone && itemSteps < subBudget && executionStepsUsed < totalBudgetForExecution) {
              runHandle.signal.throwIfAborted()
              await checkpoint.commit(session, 'request-context')

              globalStep++
              itemSteps++
              executionStepsUsed++

              const stepsLeft = maxSteps - globalStep - 1 // 汇总 1 步
              // 最后一次子步（预算耗尽）不禁工具：任务做到一半时禁工具，会把模型的调用意图挤进正文
              // （各家原生标记），decode 当纯文本后项被误判完成。改为照常提供工具，模型仍发起调用时拒执行并判失败（见下）。
              const isItemFinalStep = stepsLeft <= 0 || itemSteps >= subBudget

              const itemState = replayPlan(session.events(), planId)!
              const execMessages = planExecutingMessages(session.events(), itemState, currentItem.id, turn, imageEmbeds)
              const callable = allTools
              const { done, total } = countProgress(itemState)

              const execPrompt = buildSystemPrompt?.({
                callable,
                catalog: allTools,
                maxSteps,
                remainingSteps: maxSteps - globalStep + 1,
                plan: {
                  phase: 'executing',
                  totalItems: itemState.items.length,
                  currentIndex: itemIndex,
                  currentTitle: currentItem.title,
                  currentGoal: currentItem.goal,
                  itemStep: itemSteps,
                  itemSubBudget: subBudget,
                },
              })

              const messages = [
                ...(execPrompt ? [{ role: 'system', content: `${execPrompt.static}\n\n${execPrompt.dynamic}` } as ChatMessage] : []),
                ...execMessages,
              ]

              runHandle.update(globalStep, {
                phase: 'thinking',
                plan: {
                  phase: 'executing',
                  currentIndex: itemIndex,
                  currentItemId: currentItem.id,
                  currentTitle: currentItem.title,
                  doneCount: done,
                  totalCount: total,
                },
              })

              const result: LLMResult = await llmService.chat({
                messages,
                ...toolArgs(false),
                modelRef,
                signal: runHandle.signal,
                logs,
              })

              if (result.kind === 'text') {
                // 模型纯文本收尾 → 项结束（成功或失败由模型文本暗示，暂不解析，默认视为完成）
                const reasoning = await saveReasoning(globalStep, result.reasoning)
                record({
                  step: globalStep,
                  type: 'assistant/message',
                  text: result.text,
                  textRole: 'process',
                  ...(reasoning !== undefined ? { reasoning } : {}),
                  ...(result.providerState !== undefined ? { providerState: result.providerState } : {}),
                })
                itemConclusion = result.text
                itemDone = true
                break
              }

              // 有工具调用
              const reasoning = await saveReasoning(globalStep, result.reasoning)
              const preamble = result.text ?? ''
              if (preamble !== '' || result.providerState !== undefined || reasoning !== undefined) {
                record({
                  step: globalStep,
                  type: 'assistant/message',
                  text: preamble,
                  textRole: 'process',
                  ...(reasoning !== undefined ? { reasoning } : {}),
                  ...(result.providerState !== undefined ? { providerState: result.providerState } : {}),
                })
              }

              // 预算已耗尽：本步虽仍提供工具，但不再执行任何新调用。这些调用一律不落盘：落了就必须配对
              // tool/result，而伪造一条「未执行」的结果会让模型读到一次并不存在的执行。
              // 本项按失败收尾，原因取真实耗尽的那一侧。
              if (isItemFinalStep) {
                record({
                  type: 'plan/item-finished',
                  planId,
                  itemId: currentItem.id,
                  status: 'failed',
                  reason: stepsLeft <= 0 ? '全局预算耗尽' : '本项子预算耗尽',
                })
                itemDone = true
                break
              }

              // 记录调用并执行
              for (const call of result.calls) {
                record({ step: globalStep, type: 'tool/call', callId: call.id, name: call.name, args: call.args })
              }
              for (const call of result.calls) {
                runHandle.signal.throwIfAborted()
                const tool = allTools.find((t) => t.name === call.name)
                const identity = { callId: call.id, name: call.name, uiName: tool?.uiName ?? call.name }
                const approvalWait = createApprovalWait()
                const setWaiting = (waiting: boolean): void => {
                  approvalWait.setWaiting(waiting)
                  runHandle.update(globalStep, { phase: 'tool', tool: { ...identity, awaiting: approvalWait.state.isWaiting() } })
                }
                runHandle.update(globalStep, {
                  phase: 'tool',
                  tool: identity,
                  plan: {
                    phase: 'executing',
                    currentIndex: itemIndex,
                    currentItemId: currentItem.id,
                    currentTitle: currentItem.title,
                    doneCount: done,
                    totalCount: total,
                  },
                })
                const reporter = createToolReporter((status) => {
                  runHandle.update(globalStep, {
                    phase: 'tool',
                    tool: { ...identity, activity: status.activity, detail: status.detail, progress: status.progress },
                    plan: {
                      phase: 'executing',
                      currentIndex: itemIndex,
                      currentItemId: currentItem.id,
                      currentTitle: currentItem.title,
                      doneCount: done,
                      totalCount: total,
                    },
                  })
                })
                let outcome: CallOutcome
                const execution: ToolExecution = {
                  sessionId: session.id,
                  agentId,
                  report: reporter.report,
                  signal: runHandle.signal,
                  callId: call.id,
                  step: globalStep,
                  record,
                  setWaiting,
                  approvalWait: approvalWait.state,
                }
                try {
                  // 窄审批门：与 ReAct 同款——危险调用执行前送审，拒绝回灌失败文案。
                  // 未知工具不送审（invokeCall 会拒绝，不该让用户批准一次不会执行的调用）。
                  const { decision, protection } = tool === undefined ? { decision: 'allow' as const, protection: undefined } : await approval.gate({
                    sessionId: session.id,
                    callId: call.id,
                    name: call.name,
                    uiName: identity.uiName,
                    args: call.args,
                    step: globalStep,
                    record,
                    signal: runHandle.signal,
                    setWaiting,
                  })
                  outcome = decision === 'deny'
                    ? { ok: false, content: APPROVAL_DENIED_NOTICE, durationMs: 0 }
                    : await invokeCall(call, tool, execution)
                  // 保护快照随执行事实落盘：危险调用（含 auto/会话记忆放行）事后可追溯放行依据。
                  if (protection !== undefined) outcome = { ...outcome, protection }
                } finally {
                  reporter.dispose()
                }
                record({ step: globalStep, type: 'tool/result', callId: call.id, name: call.name, ...outcome })
                await checkpoint.commit(session, 'tool-outcome')
              }
            }

            if (itemDone) {
              // 从事件重放确定状态：如果没被失败标记过（子预算耗尽分支里直接写了 failed），默认 done
              // 这里简单处理：正常文本收尾 → done；显式写了 failed 的分支已经提前 return 了
              const finalItemState = replayPlan(session.events(), planId)?.items.find((it) => it.id === currentItem.id)
              const alreadyMarked = finalItemState && finalItemState.status !== 'pending' && finalItemState.status !== 'running'
              if (!alreadyMarked) {
                record({ type: 'plan/item-finished', planId, itemId: currentItem.id, status: 'done', conclusion: itemConclusion })
              }
            } else {
              // itemDone = false 跳出 while（预算耗尽但未达子预算上限）
              record({
                type: 'plan/item-finished',
                planId,
                itemId: currentItem.id,
                status: 'failed',
                reason: '全局预算耗尽',
              })
              record({ type: 'plan/aborted', planId, reason: 'budget-exhausted', text: '全局预算耗尽。' })
              break
            }

            await checkpoint.commit(session, 'turn-finished')
          }

          // ============ 阶段 3：汇总（1 次请求，无工具） ============
          globalStep++
          await checkpoint.commit(session, 'request-context')

          const finalState = replayPlan(session.events(), planId)!
          const doneCount = finalState.items.filter((it) => it.status === 'done').length
          runHandle.update(globalStep, {
            phase: 'thinking',
            plan: { phase: 'summarizing', doneCount, totalCount: finalState.items.length },
          })

          const summaryMessages = planSummarizingMessages(session.events(), finalState, turn, imageEmbeds)
          const summaryPrompt = buildSystemPrompt?.({
            callable: [],
            catalog: allTools,
            maxSteps,
            remainingSteps: 1,
            plan: { phase: 'summarizing', totalItems: finalState.items.length, currentIndex: finalState.items.length },
          })

          const summaryChatMessages = [
            ...(summaryPrompt ? [{ role: 'system', content: `${summaryPrompt.static}\n\n${summaryPrompt.dynamic}` } as ChatMessage] : []),
            ...summaryMessages,
          ]

          const summaryResult: LLMResult = await llmService.chat({
            messages: summaryChatMessages,
            ...toolArgs(true),
            modelRef,
            signal: runHandle.signal,
            logs,
          })

          const finalText = summaryResult.kind === 'text' ? summaryResult.text : (summaryResult.text ?? '')
          record({ step: globalStep, type: 'assistant/message', text: finalText, textRole: 'answer' })
          await checkpoint.commit(session, 'turn-finished')
          return { kind: 'done', content: finalText }
        } catch (error) {
          if (!runHandle.signal.aborted) throw error
          record({ type: 'plan/aborted', planId, reason: 'user-abort', text: '已停止本轮任务。' })
          await checkpoint.commit(session, 'turn-finished')
          return { kind: 'done', content: '已停止本轮任务。' }
        } finally {
          runHandle.end()
        }
      },
    }))
  },
}

// —— 辅助 ——

interface CallOutcome { ok: boolean; content: string; data?: Record<string, unknown>; durationMs: number; protection?: ProtectionSnapshot }

async function invokeCall(
  call: { id: string; name: string; args: Record<string, unknown> },
  tool: Tool | undefined,
  execution?: ToolExecution,
): Promise<CallOutcome> {
  const startedAt = Date.now()
  const elapsed = (): number => Date.now() - startedAt
  if (tool === undefined) return { ok: false, content: `未知工具：${call.name}`, durationMs: elapsed() }
  try {
    const raw = await tool.run(call.args, execution)
    if (typeof raw === 'string') return { ok: true, content: raw, durationMs: elapsed() }
    const ok = raw.ok ?? true
    return raw.data === undefined
      ? { ok, content: raw.content, durationMs: elapsed() }
      : { ok, content: raw.content, data: raw.data, durationMs: elapsed() }
  } catch (error) {
    if (execution?.signal?.aborted === true) throw error
    return { ok: false, content: errorMessage(error), durationMs: elapsed() }
  }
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

/**
 * 从规划阶段模型输出中解析计划 items。
 *
 * 规划 prompt 强要求只输出 JSON 数组，但模型可能带 ```json 围栏或前后杂文。
 * 解析策略：先取围栏块，再按括号深度配对扫描裸数组（dependencies 是嵌套数组，
 * 非贪婪正则会在第一个 ] 截断），逐个 JSON.parse；
 * 第一个成功解析为数组且每项有 title+goal 的即返回。全部失败返回空数组。
 */
function parsePlanItems(result: LLMResult): { id: string; title: string; goal: string; dependencies: string[] }[] {
  const raw = result.kind === 'text' ? result.text : (result.text ?? '')
  if (raw.trim() === '') return []

  const candidates: string[] = []
  const fencedMatch = raw.match(/```json\s*([\s\S]*?)```/)
  if (fencedMatch?.[1]) candidates.push(fencedMatch[1])
  // 裸数组：从每个顶层 [ 扫到配对的 ]，跳过已提取区间，避免把嵌套子数组当候选。
  let cursor = 0
  while (true) {
    const start = raw.indexOf('[', cursor)
    if (start === -1) break
    const end = matchBracket(raw, start)
    if (end === -1) break
    candidates.push(raw.slice(start, end + 1))
    cursor = end + 1
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (!Array.isArray(parsed)) continue
      const items = parsed
        .filter((it: any) => it && typeof it.title === 'string' && typeof it.goal === 'string')
        .map((it: any, idx: number) => ({
          id: `item-${idx + 1}`,
          title: it.title.trim(),
          goal: it.goal.trim(),
          dependencies: Array.isArray(it.dependencies) ? it.dependencies.filter((d: any) => typeof d === 'string') : (idx > 0 ? [`item-${idx}`] : []),
        }))
      // 依赖合法性校验：模型可能在 dependencies 里引用自己起的 id（如 "search"），
      // 而 id 已被上面按数组顺序覆盖为 item-N。引用不存在的依赖会让 computeReady 永远返回空（静默死锁），
      // 所以这里过滤掉无效引用并留痕，而不是等运行时才发现计划跑不动。
      const validIds = new Set(items.map((it: { id: string }) => it.id))
      for (const item of items) {
        const invalid = item.dependencies.filter((d: string) => !validIds.has(d))
        if (invalid.length > 0) {
          console.warn(`[pae-loop] 计划项 ${item.id} 引用了不存在的依赖：${invalid.join(', ')}，已过滤`)
          item.dependencies = item.dependencies.filter((d: string) => validIds.has(d))
        }
      }
      if (items.length > 0) return items
    } catch {
      // 不是有效 JSON，继续下一个候选
    }
  }

  // 空计划 = 协议违约：规划 prompt 要求只输出 JSON 计划，循环据此让本轮失败。
  // TODO(重试机制)：如果未来测试数据显示模型经常输出"有 JSON 候选但 parse 失败"的格式错误，
  // 可以把 parse 错误反馈给模型重试（内存里进行不落盘、最多 2 次、消耗规划预算）。
  // 当前没有数据支撑，贸然加重试是过度防御。
  return []
}

/** 找 start 处 [ 配对的 ]；按深度配对，跳过字符串内的括号与转义。未配对返回 -1。 */
function matchBracket(raw: string, start: number): number {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (ch === '"') {
      inString = !inString
      continue
    }
    if (inString) continue
    if (ch === '[') depth++
    else if (ch === ']' && --depth === 0) return i
  }
  return -1
}
