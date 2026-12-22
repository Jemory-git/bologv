/**
 * ReAct 循环：请求 → 工具 → 回灌。
 *
 * 工具下发策略：
 *   - favorite（用户标记常用，含强制 favorite 的 query_capabilities）每轮必带
 *   - 会话 discovered：从本会话事件投影累积（tool/result.data.discoveredTools），
 *     跨轮持久、会话隔离、重启可恢复——不在单例里持有跨会话状态
 *   - 工具下发数量不截断；收尾步照常下发，但最末一步产生的调用一律拒执行（见下）
 *   - 执行门禁：只执行本轮已下发的工具，未下发的调用回灌激活指引——
 *     「模型可调用 ⟺ 本轮已下发」，与发现协议保持一致
 *
 * 工具执行完全通用：run 返回 string 或 {ok?, content, data}，原样记入 tool/result，
 * 不认识任何具体工具；发现等结构化副产物由投影消费。
 * 成功与失败的约定：对象结果以工具自报的 ok 为准（缺省成功），抛错由循环兜底成失败。
 *
 * 轮次与步：一次 run 分配一个 turn（接在日志最后一条之后），轮内每次模型请求推进一个 step，
 * 本轮所有事件都带上这两个编号。maxSteps 是本轮请求次数上限；工具结果必须由下一次请求消费才有意义，
 * 所以「执行工具」的前提是「还有一次请求」（step < maxSteps），每个已执行的调用都必然有真实结果，
 * 不存在「记录了调用却只能伪造结果」的中间态。
 * 收尾步（step === maxSteps）不用 tool_choice:'none' 禁工具：任务做到一半时禁工具，会把模型的
 * 调用意图挤进正文（各家原生调用标记，协议层只能当纯文本），用户看到的就是一段标记。改为照常
 * 下发工具，最末一步产生的调用一律拒执行——与 plan-and-execute 的项末子步同款策略。
 *
 * 本插件向 LoopRegistry 注册 'react'，不 provide 同名服务——同一容器可并存多种循环。
 */

import { errorMessage } from '@pkg/errors'
import type { PluginObject } from '@pkg/cordis'
import {
  CHECKPOINT_SERVICE_NAME,
  SESSION_MANAGER_SERVICE_NAME,
  referenceWorkPath,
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
import { DISCOVERED_TOOLS_DATA_KEY, QUERY_CAPABILITIES_TOOL_NAME, TOOL_REGISTRY_SERVICE_NAME, createApprovalWait, type Tool, type ToolExecution, type ToolRegistry } from '@pkg/tools'
import { APPROVAL_DENIED_NOTICE, APPROVAL_SERVICE_NAME, type ApprovalService } from '@pkg/approval/types.ts'
import {
  LOOP_REGISTRY_SERVICE_NAME,
  RA_LOOP_KIND,
  RUNS_SERVICE_NAME,
  type Callable,
  type AgentAction,
  type ImageEmbedResolver,
  type LoopRegistry,
  type Runs,
} from '../types.ts'
import { toChatMessages } from './projection.ts'
import { createToolReporter } from '../report.ts'

// 暂不截断下发工具数量；保留接缝，未来需要时再调小。
const MAX_SEND_TOOLS = Number.MAX_SAFE_INTEGER

// 步数用尽时的收尾说明：既是 run/aborted 事件的 text（界面渲染成独立系统提示），
// 也是 run 的返回值兜底——委托方拿到的 content 不能为空。
const MAX_STEPS_NOTICE = '本轮步数已用尽，未执行的调用已取消；发送新消息可继续。'

export const raLoopPlugin: PluginObject = {
  name: 'ra-loop',
  inject: [LLM_SERVICE_NAME, TOOL_REGISTRY_SERVICE_NAME, SESSION_MANAGER_SERVICE_NAME, CHECKPOINT_SERVICE_NAME, LOOP_REGISTRY_SERVICE_NAME, RUNS_SERVICE_NAME, APPROVAL_SERVICE_NAME],
  apply(ctx, config) {
    const llmService = ctx.require<LLMService>(LLM_SERVICE_NAME)
    const toolRegistry = ctx.require<ToolRegistry>(TOOL_REGISTRY_SERVICE_NAME)
    const sessionManager = ctx.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
    // 落盘是耐用性契约，不是可选增强：缺失时 boot 直接失败，绝不让三个安全点静默失效。
    const checkpoint = ctx.require<CheckpointService>(CHECKPOINT_SERVICE_NAME)
    const loops = ctx.require<LoopRegistry>(LOOP_REGISTRY_SERVICE_NAME)
    // 运行态：本循环只上报「在等模型 / 在跑工具」，工具内部动作由工具自己补。
    const runs = ctx.require<Runs>(RUNS_SERVICE_NAME)
    // 窄审批门：危险调用在执行前送审；普通调用零打扰直通。
    const approval = ctx.require<ApprovalService>(APPROVAL_SERVICE_NAME)
    const resolveImageEmbeds = config?.resolveImageEmbeds as ImageEmbedResolver | undefined

    ctx.effect(loops.register(RA_LOOP_KIND, {
      async run(input, context) {
        const { sessionId, agentId, modelRef, maxSteps, buildSystemPrompt, actions = [] } = context
        // 本会话的模型日志：本轮所有模型 HTTP 调用写 http.log，body/解码结果写 model.log。
        const logs = sessionManager.modelCallLogs(sessionId)
        // 本轮会话身份在 run 开始时冻结：后台运行期间用户可能切走，不能再读 active。
        const session = sessionManager.sessionOf(sessionId)
        // 一次 run 就是一轮：轮次接在日志最后一条之后，由这里分配并随每个事件下发给会话。
        const turn = (session.events().at(-1)?.turn ?? 0) + 1
        /**
         * 本轮事件的唯一写入口：轮次随 run 固定，其余事实由事件自己携带。
         * step 只出现在模型请求产生的事件上（1..N）；轮开场事实（用户发言 / 接手）不属于任何请求。
         */
        const record = (payload: SessionPayload): void => {
          session.append({ turn, ...payload })
        }

        // 轮开场：用户发言，或从另一个 agent 接手。接手指不伪造用户消息——
        // 交接说明已在上一条 tool/result 里，模型读得到；这里只记编排事实。
        if (input.kind === 'handoff') {
          record({
            type: 'agent/handoff',
            from: input.from,
            to: input.to,
            ...(input.reason !== undefined ? { reason: input.reason } : {}),
          })
        } else {
          const references = input.references ?? []
          record({
            type: 'user/message',
            text: input.text,
            ...(references.length > 0 ? { references: [...references] } : {}),
          })
        }

        // 执行用工具实例按本会话构建：沙箱根、暂存目录、读保护与 skill 归属都绑定到它。
        const tools = await toolRegistry.forSession(sessionId)
        const allTools = tools.list()
        const favoriteToolNames = new Set(allTools.filter((t) => tools.isFavorite(t.name)).map((t) => t.name))

        // 引用集合在 run 内恒定（循环只追加 assistant/tool 事件），解析一次即可，避免每步重读磁盘。
        const imageEmbeds = await resolveImageEmbeds?.(collectReferences(session.events()), modelRef) ?? new Map()

        /**
         * 思考全文落会话目录，事件只留摘要。
         * 写失败不影响本轮：思考是展示信息，不是模型可见历史，缺失时 UI 少一行即可。
         */
        const saveReasoning = async (step: number, text: string | undefined): Promise<ReasoningMeta | undefined> => {
          if (text === undefined || text.trim() === '') return undefined
          try {
            return await sessionManager.saveReasoning(session, turn, step, text)
          } catch (error) {
            console.warn('[loop] 思考记录保存失败：', error)
            return undefined
          }
        }

        // 预算即边界：每一步要么以文本结束，要么把工具结果回灌后再走下一步。
        // 收尾步照常下发工具，但该步发起的调用不执行、也不记录，由 isFinalStep 分支收尾。
        //
        // 运行态快照的唯一出口：本轮每次状态变化都从这里广播，UI 不解析会话事件去猜进展；
        // finally 把「异常、取消、正常收尾」统一收敛回 idle，界面不会停在「正在下载」。
        const runHandle = runs.begin({ sessionId: session.id, turn })
        /** 取消时需要知道中止发生在第几步；for 的 step 是块级作用域，这里单独跟踪。 */
        let currentStep = 1
        try {
          for (let step = 1; step <= maxSteps; step += 1) {
            currentStep = step
            // 取消安全点：进入本步前先感知用户停止。
            runHandle.signal.throwIfAborted()
            // 安全点：请求模型之前保证历史已落盘。
            await checkpoint.commit(session, 'request-context')

            const events = session.events()
            const remainingSteps = maxSteps - step + 1
            const isFinalStep = remainingSteps === 1

            // 本会话已激活的工具（事件投影，累积）；与启用注册表取交集，排除已在 favorite 的。
            const discovered = projectDiscovered(events)
            const favoriteTools = allTools.filter((t) => favoriteToolNames.has(t.name))
            const discoveredTools = allTools.filter((t) => discovered.has(t.name) && !favoriteToolNames.has(t.name))
            const sendList = [...favoriteTools, ...discoveredTools].slice(0, MAX_SEND_TOOLS)
            // 编排动作与工具同列下发：模型侧只有 tool_call 一种发起方式，
            // 差别在执行结果的解释——动作不由工具表治理，也不参与发现 / 收藏。
            const actionMap = new Map(actions.map((action) => [action.name, action]))
            const callable: Callable[] = [...sendList, ...actions]
            const sentNames = new Set(callable.map((item) => item.name))

            // A 方案：static + dynamic 并入一条 system 消息，置于历史之前。
            const history = toChatMessages(events, imageEmbeds)
            const prompt = buildSystemPrompt?.({ callable, catalog: allTools, maxSteps, remainingSteps })
            const messages: ChatMessage[] = prompt === undefined
              ? history
              : [{ role: 'system', content: `${prompt.static}\n\n${prompt.dynamic}` }, ...history]

            runHandle.update(step, { phase: 'thinking' })

            // 调用model
            const result: LLMResult = await llmService.chat({
              messages,
              tools: callable.map((item) => ({
                name: item.name,
                description: item.description,
                parameters: item.parameters,
              })),
              toolChoice: 'auto',
              modelRef,
              // 取消要连模型请求一起中止，否则停止后仍在等响应。
              signal: runHandle.signal,
              // 模型 HTTP 调用归到本会话 http.log，body/结果归 model.log。
              logs,
            })

            if (result.kind === 'text') {
              const reasoning = await saveReasoning(step, result.reasoning)
              record({
                step,
                type: 'assistant/message',
                text: result.text,
                textRole: 'answer',
                ...(reasoning !== undefined ? { reasoning } : {}),
                ...(result.providerState !== undefined ? { providerState: result.providerState } : {}),
              })
              await checkpoint.commit(session, 'turn-finished')
              return { kind: 'done', content: result.text }
            }

            // 推理信封与「调用前的说明文字」同属这一轮 assistant 消息，一起落一条事件；
            // 投影据此把信封、文字与 tool_calls 合并回同一条消息，用户也因此看得到调用原因。
            const reasoning = await saveReasoning(step, result.reasoning)
            const preamble = result.text ?? ''
            if (preamble !== '' || result.providerState !== undefined || reasoning !== undefined) {
              record({
                step,
                type: 'assistant/message',
                text: preamble,
                // 收尾步模型仍发起调用：本轮已无下一次请求消费结果，这段前言就是本轮答复（见下方的 max-steps 分支）。
                textRole: isFinalStep ? 'answer' : 'process',
                ...(reasoning !== undefined ? { reasoning } : {}),
                ...(result.providerState !== undefined ? { providerState: result.providerState } : {}),
              })
            }

            // 收尾步模型仍发起调用：这些调用一律不执行、也不记录——记了就必须配对 tool/result，
            // 而伪造一条「未执行」的结果会让模型读到一次并不存在的执行。
            // 中止说明只落在 run/aborted：界面把它渲染成独立系统提示，不混进模型正文——否则两段同款
            // 排版会让用户以为「步数已用尽」也是模型说的话。
            if (isFinalStep) {
              record({ step, type: 'run/aborted', reason: 'max-steps', text: MAX_STEPS_NOTICE })
              await checkpoint.commit(session, 'turn-finished')
              return { kind: 'done', content: preamble !== '' ? preamble : MAX_STEPS_NOTICE }
            }

            // 先记录本轮所有调用（投影合并为一条 assistant.tool_calls），再并行执行、按原顺序回灌结果。
            // 能走到这里说明还有下一次请求消费结果（step < maxSteps），因此每个调用都必然有真实结果。
            // 同一轮的多个调用相互独立（parallel tool calls 语义），并行只压缩墙钟时间，不改变
            // 事件日志形状——结果仍按调用顺序落库，投影按 callId 匹配，与串行逐字一致。
            for (const call of result.calls) {
              record({ step, type: 'tool/call', callId: call.id, name: call.name, args: call.args })
            }

            // 取消安全点：派发前感知用户停止；并行任务共享同一信号，取消会同时中止所有在跑工具。
            runHandle.signal.throwIfAborted()

            // 动作必须独占一步：移交意味着本 agent 到此为止，同批再执行别的调用语义矛盾。
            // 整批不执行并写失败结果回灌，给模型重试机会——不静默丢弃调用。
            if (result.calls.some((call) => actionMap.has(call.name)) && result.calls.length > 1) {
              for (const call of result.calls) {
                record({
                  step,
                  type: 'tool/result',
                  callId: call.id,
                  name: call.name,
                  ok: false,
                  content: '移交动作必须单独发起：本批调用均未执行。',
                  durationMs: 0,
                })
              }
              await checkpoint.commit(session, 'tool-outcome')
              continue
            }

            // 并行执行：allSettled 永不 reject。单个工具的失败由 invokeCall 兜成 outcome；
            // 只有取消信号触发的抛错会以 rejected 结算（见 invokeCall 的 signal 分支），统一在下方感知。
            const settled = await Promise.allSettled(
              result.calls.map(async (call): Promise<CallOutcome> => {
                const action = actionMap.get(call.name)
                const tool = allTools.find((t) => t.name === call.name)
                const identity = { callId: call.id, name: call.name, uiName: action?.uiName ?? tool?.uiName ?? call.name }
                const approvalWait = createApprovalWait()
                const setWaiting = (waiting: boolean): void => {
                  approvalWait.setWaiting(waiting)
                  runHandle.update(step, { phase: 'tool', tool: { ...identity, awaiting: approvalWait.state.isWaiting() } })
                }

                // 先报「在跑哪个工具」：多工具按 callId 合并进运行态集合，互不覆盖。
                runHandle.update(step, { phase: 'tool', tool: identity })

                // 工具身份由循环补齐，工具自己只知道动作与进度；节流也在这条通道上统一做。
                const toolReporter = createToolReporter((status) => {
                  runHandle.update(step, {
                    phase: 'tool',
                    tool: { ...identity, activity: status.activity, detail: status.detail, progress: status.progress },
                  })
                })
                // 传给工具的是纯执行上下文；toolReporter 的节流与 dispose 是循环的通道细节，不外泄。
                const execution: ToolExecution = {
                  sessionId: session.id,
                  agentId,
                  report: toolReporter.report,
                  signal: runHandle.signal,
                  callId: call.id,
                  step,
                  record,
                  setWaiting,
                  approvalWait: approvalWait.state,
                }
                try {
                  // 窄审批门：只拦真正会执行的工具调用——移交动作、未知/未激活工具不送审
                  //（后者反正会被 invokeCall 拒绝，不该让用户批准一次不会执行的调用）。
                  if (action === undefined && tool !== undefined && sentNames.has(call.name)) {
                    const { decision, protection } = await approval.gate({
                      sessionId: session.id,
                      callId: call.id,
                      name: call.name,
                      uiName: identity.uiName,
                      args: call.args,
                      step,
                      record,
                      signal: runHandle.signal,
                      setWaiting,
                    })
                    if (decision === 'deny') {
                      return { kind: 'tool', ok: false, content: APPROVAL_DENIED_NOTICE, durationMs: 0, ...(protection !== undefined ? { protection } : {}) }
                    }

                    const outcome = await invokeCall(call, tool, action, sentNames, execution)
                    // 保护快照随执行事实落盘：危险调用（含 auto/会话记忆放行）事后可追溯放行依据。
                    return protection === undefined ? outcome : { ...outcome, protection }
                  }
                  return await invokeCall(call, tool, action, sentNames, execution)
                } finally {
                  // 停表：否则节流定时器可能在本轮结束后还广播过期状态。
                  toolReporter.dispose()
                }
              }),
            )

            // 按原始调用顺序回写结果。被取消的调用（rejected）不落 tool/result——与串行中止语义
            // 一致：只为已执行完的调用配对结果。非取消的异常理论上不会发生（invokeCall 已兜住所有
            // 工具错误），一旦出现就抛出让循环按异常收尾，避免静默留下缺失 tool/result 的不平衡历史。
            for (let i = 0; i < result.calls.length; i += 1) {
              const call = result.calls[i]!
              const s = settled[i]!
              if (s.status === 'fulfilled') {
                const value = s.value
                // 移交：先配对本条结果，再终止本轮——接手方的首条请求必须能看到完整往返，
                // 悬空的 tool_call 会被模型协议拒绝。
                if (value.kind === 'handoff') {
                  record({
                    step,
                    type: 'tool/result',
                    callId: call.id,
                    name: call.name,
                    ok: true,
                    content: value.content,
                    durationMs: value.durationMs,
                  })
                  await checkpoint.commit(session, 'tool-outcome')
                  return {
                    kind: 'handoff',
                    to: value.to,
                    content: value.content,
                    ...(value.reason !== undefined ? { reason: value.reason } : {}),
                  }
                }
                record({
                  step,
                  type: 'tool/result',
                  callId: call.id,
                  name: call.name,
                  ok: value.ok,
                  content: value.content,
                  ...(value.data !== undefined ? { data: value.data } : {}),
                  durationMs: value.durationMs,
                  ...(value.protection !== undefined ? { protection: value.protection } : {}),
                })
                // 工具产物（生成的图片等）可能很贵且不可复得：结果一出内存就立刻写盘，不等下一个
                // 检查点。commit 内部的串行 flush 链保证并发提交不打乱 seq、不丢事件。
                await checkpoint.commit(session, 'tool-outcome')
              } else if (!runHandle.signal.aborted) {
                throw s.reason
              }
            }

            // 取消感知放在回写之后：已完成的结果先落盘，再抛出让 catch 记 run/aborted 收尾。
            runHandle.signal.throwIfAborted()
          }

          // 预算内每一步都以文本或违约收尾，只可能在 maxSteps < 1 时走到这里（注册表已校验为正整数）。
          throw new Error('react: maxSteps 必须 >= 1，循环未执行')
        } catch (error) {
          // 用户取消不是失败：记一条中止事实后正常收尾；其余异常原样上抛。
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

/** 一次调用的结局：工具成功 / 失败，或一次移交。移交不是失败——它结束本轮，由编排层接力。 */
type CallOutcome =
  | { kind: 'tool'; ok: boolean; content: string; data?: Record<string, unknown>; durationMs: number; protection?: ProtectionSnapshot }
  | { kind: 'handoff'; to: string; content: string; reason?: string; durationMs: number; protection?: ProtectionSnapshot }

/**
 * 执行一次调用。调用方只管落库，不必在每个失败分支里重复 append。
 *
 * 动作优先于工具：命中动作即走控制流分支，不查工具表——循环因此不需要认识任何具体工具。
 * 未知工具 → 直接失败；未激活 → 回灌激活指引（发现协议）；执行抛错 → 记失败。
 * 耗时在这里实测（覆盖所有返回分支）：并行时 result.ts − call.ts 会退化成整批墙钟时间。
 */
async function invokeCall(
  call: { id: string; name: string; args: Record<string, unknown> },
  tool: Tool | undefined,
  action: AgentAction | undefined,
  sentNames: ReadonlySet<string>,
  execution?: ToolExecution,
): Promise<CallOutcome> {
  const startedAt = Date.now()
  const elapsed = (): number => Date.now() - startedAt

  if (action !== undefined) {
    try {
      // 动作恒在本轮下发，不存在「未激活」；结果只有一种语义：把会话交给谁。
      const outcome = await action.run(call.args)
      return {
        kind: 'handoff',
        to: outcome.to,
        content: outcome.content,
        ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
        durationMs: elapsed(),
      }
    } catch (error) {
      if (execution?.signal?.aborted === true) throw error
      return { kind: 'tool', ok: false, content: errorMessage(error), durationMs: elapsed() }
    }
  }

  if (tool === undefined) return { kind: 'tool', ok: false, content: `未知工具：${call.name}`, durationMs: elapsed() }
  if (!sentNames.has(call.name)) {
    return {
      kind: 'tool',
      ok: false,
      content: `工具 ${call.name} 未在本轮激活，不能直接调用。先调用 ${QUERY_CAPABILITIES_TOOL_NAME} 查询并激活，再调用。`,
      durationMs: elapsed(),
    }
  }

  try {
    // 通用执行：文本进 content，结构化副产物进 data，原样记录，不认识具体工具。
    const raw = await tool.run(call.args, execution)
    // 纯文本无法表达否定，视为成功；对象结果以工具自报的 ok 为准（缺省成功）。
    if (typeof raw === 'string') return { kind: 'tool', ok: true, content: raw, durationMs: elapsed() }
    const ok = raw.ok ?? true
    return raw.data === undefined
      ? { kind: 'tool', ok, content: raw.content, durationMs: elapsed() }
      : { kind: 'tool', ok, content: raw.content, data: raw.data, durationMs: elapsed() }
  } catch (error) {
    // 用户取消不是工具失败：抛给循环按 run/aborted 收尾，不记成一次失败的工具结果。
    if (execution?.signal?.aborted === true) throw error
    // 剥掉 "Error:" / "ModelConfigError:" 之类的类名前缀，只给模型可读消息。
    return { kind: 'tool', ok: false, content: errorMessage(error), durationMs: elapsed() }
  }
}

/** 从本会话事件投影累积已激活的工具名（union 所有 tool/result.data.discoveredTools）。 */
function projectDiscovered(events: readonly SessionEvent[]): Set<string> {
  const names = new Set<string>()
  for (const event of events) {
    if (event.type !== 'tool/result' || !event.ok) continue
    const list = event.data?.[DISCOVERED_TOOLS_DATA_KEY]
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (typeof item === 'string') names.add(item)
    }
  }
  return names
}

/**
 * 收集历史中出现过的引用，按**模型读取路径**（快照优先）去重并保持首次出现顺序。
 * 不能按原始 path 去重：同一文件改过再引用会生成新快照，按 path 会吞掉后来那一版，
 * 导致后来消息的锚点指向新快照、内嵌却是旧字节。
 */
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
