/**
 * ReAct 循环：请求 → 工具 → 回灌。
 *
 * 工具下发策略：
 *   - favorite（用户标记常用，含强制 favorite 的 query_capabilities）每轮必带
 *   - 会话 discovered：从本会话事件投影累积（tool/result.data.discoveredTools），
 *     跨轮持久、会话隔离、重启可恢复——不在单例里持有跨会话状态
 *   - 最后一次请求不提供任何工具（收尾请求），其余请求不截断下发数量
 *   - 执行门禁：只执行本轮已下发的工具，未下发的调用回灌激活指引——
 *     「模型可调用 ⟺ 本轮已下发」，与发现协议保持一致
 *
 * 工具执行完全通用：run 返回 string 或 {ok?, content, data}，原样记入 tool/result，
 * 不认识任何具体工具；发现等结构化副产物由投影消费。
 * 成功与失败的约定：对象结果以工具自报的 ok 为准（缺省成功），抛错由循环兜底成失败。
 *
 * 轮次与步：一次 run 分配一个 turn（接在日志最后一条之后），轮内每次模型请求推进一个 step，
 * 本轮所有事件都带上这两个编号。maxSteps 是本轮请求次数上限，且最后一次请求不提供工具：
 * 工具结果必须由下一次请求消费才有意义，所以「执行工具」的前提是「还有一次请求」（step < maxSteps）。
 * 因此每个已执行的调用都必然有真实结果，不存在「记录了调用却只能伪造结果」的中间态；
 * 收尾请求是一次纯文字的请求——它拿不到工具，也不会再浪费一次请求去消费被拒的调用。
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
  type ReasoningMeta,
  type ReferenceMeta,
  type SessionEvent,
  type SessionManager,
  type SessionPayload,
} from '@pkg/session'
import { LLM_SERVICE_NAME } from '@pkg/models/language/types.ts'
import type { ChatMessage, LLMResult, LLMService } from '@pkg/models/language/types.ts'
import { DISCOVERED_TOOLS_DATA_KEY, QUERY_CAPABILITIES_TOOL_NAME, TOOL_REGISTRY_SERVICE_NAME, type Tool, type ToolExecution, type ToolRegistry } from '@pkg/tools'
import {
  LOOP_REGISTRY_SERVICE_NAME,
  RA_LOOP_KIND,
  RUNS_SERVICE_NAME,
  type ImageEmbedResolver,
  type LoopRegistry,
  type Runs,
} from '../types.ts'
import { toChatMessages } from './projection.ts'
import { createToolReporter } from '../report.ts'

// 暂不截断下发工具数量；保留接缝，未来需要时再调小。
const MAX_SEND_TOOLS = Number.MAX_SAFE_INTEGER

export const raLoopPlugin: PluginObject = {
  name: 'ra-loop',
  inject: [LLM_SERVICE_NAME, TOOL_REGISTRY_SERVICE_NAME, SESSION_MANAGER_SERVICE_NAME, CHECKPOINT_SERVICE_NAME, LOOP_REGISTRY_SERVICE_NAME, RUNS_SERVICE_NAME],
  apply(ctx, config) {
    const llmService = ctx.require<LLMService>(LLM_SERVICE_NAME)
    const toolRegistry = ctx.require<ToolRegistry>(TOOL_REGISTRY_SERVICE_NAME)
    const sessionManager = ctx.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
    // 落盘是耐用性契约，不是可选增强：缺失时 boot 直接失败，绝不让三个安全点静默失效。
    const checkpoint = ctx.require<CheckpointService>(CHECKPOINT_SERVICE_NAME)
    const loops = ctx.require<LoopRegistry>(LOOP_REGISTRY_SERVICE_NAME)
    // 运行态：本循环只上报「在等模型 / 在跑工具」，工具内部动作由工具自己补。
    const runs = ctx.require<Runs>(RUNS_SERVICE_NAME)
    const resolveImageEmbeds = config?.resolveImageEmbeds as ImageEmbedResolver | undefined

    ctx.effect(loops.register(RA_LOOP_KIND, {
      async run(input, context) {
        const { sessionId, modelRef, maxSteps, buildSystemPrompt } = context
        // 本会话的模型日志：本轮所有模型 HTTP 调用写 http.log，body/解码结果写 model.log。
        const logs = sessionManager.modelCallLogs(sessionId)
        // 本轮会话身份在 run 开始时冻结：后台运行期间用户可能切走，不能再读 active。
        const session = sessionManager.sessionOf(sessionId)
        const agentId = await sessionManager.getAgentId(sessionId)
        const references = input.references ?? []
        // 一次 run 就是一轮：轮次接在日志最后一条之后，由这里分配并随每个事件下发给会话。
        const turn = (session.events().at(-1)?.turn ?? 0) + 1
        /**
         * 本轮事件的唯一写入口：轮次随 run 固定，其余事实由事件自己携带。
         * step 只出现在模型请求产生的事件上（1..N）；用户输入开启一轮，不属于任何请求。
         */
        const record = (payload: SessionPayload): void => {
          session.append({ turn, ...payload })
        }

        record({
          type: 'user/message',
          text: input.text,
          ...(references.length > 0 ? { references: [...references] } : {}),
        })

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
        // 最后一次请求不提供工具——结果必须由下一次请求消费，所以本轮不会产生没有结果的调用。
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
            // 收尾回合硬禁工具：API 侧仍下发已激活工具集（含 query_capabilities，非空，保证 tool_choice 合法），
            // 靠 tool_choice:'none' 在采样侧拦截；prompt 侧 callable 置空，保持「本次不提供工具」的诚实声明。
            const toolsForbidden = isFinalStep

            // 本会话已激活的工具（事件投影，累积）；与启用注册表取交集，排除已在 favorite 的。
            const discovered = projectDiscovered(events)
            const favoriteTools = allTools.filter((t) => favoriteToolNames.has(t.name))
            const discoveredTools = allTools.filter((t) => discovered.has(t.name) && !favoriteToolNames.has(t.name))
            const sendList = [...favoriteTools, ...discoveredTools].slice(0, MAX_SEND_TOOLS)
            const callable = toolsForbidden ? [] : sendList
            const toolChoice: 'none' | 'auto' = toolsForbidden ? 'none' : 'auto'
            const sentNames = new Set(sendList.map((t) => t.name))

            // A 方案：static + dynamic 并入一条 system 消息，置于历史之前。
            const history = toChatMessages(events, imageEmbeds)
            const prompt = buildSystemPrompt?.({ callable, catalog: allTools, maxSteps })
            const messages: ChatMessage[] = prompt === undefined
              ? history
              : [{ role: 'system', content: `${prompt.static}\n\n${prompt.dynamic}` }, ...history]

            runHandle.update(step, { phase: 'thinking' })

            // 调用model
            const result: LLMResult = await llmService.chat({
              messages,
              tools: sendList.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              })),
              toolChoice,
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
              return result.text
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
                // 收尾步模型仍调用工具属违约，此时这段前言就是本轮答复（见下方的 max-steps 分支）。
                textRole: isFinalStep ? 'answer' : 'process',
                ...(reasoning !== undefined ? { reasoning } : {}),
                ...(result.providerState !== undefined ? { providerState: result.providerState } : {}),
              })
            }

            // 收尾回合已用 tool_choice:none 禁工具，模型仍返回调用属于违约。这些调用不记录：
            // 记了就必须配对 tool/result，而伪造一条「未执行」的结果会让模型读到一次并不存在的执行。
            // 已经记录的前言仍是本轮答复，用户不会只看到一句中止通知。
            if (isFinalStep) {
              const text = '本轮已达循环次数上限，停止调用tools，并退出循环。发送新消息可继续处理。'
              record({ step, type: 'run/aborted', reason: 'max-steps', text })
              await checkpoint.commit(session, 'turn-finished')
              return preamble !== '' ? preamble : text
            }

            // 先记录本轮所有调用（投影合并为一条 assistant.tool_calls），再逐个执行回灌结果。
            // 能走到这里说明还有下一次请求消费结果（step < maxSteps），因此每个调用都必然有真实结果。
            for (const call of result.calls) {
              record({ step, type: 'tool/call', callId: call.id, name: call.name, args: call.args })
            }

            for (const call of result.calls) {
              runHandle.signal.throwIfAborted()
              const tool = allTools.find((t) => t.name === call.name)
              const identity = { callId: call.id, name: call.name, uiName: tool?.uiName ?? call.name }
              // 只报「在跑哪个工具」；具体在做下载还是解压由工具自报，循环不猜。
              runHandle.update(step, { phase: 'tool', tool: identity })
              // 工具身份由循环补齐，工具自己只知道动作与进度；节流也在这条通道上统一做。
              const toolReporter = createToolReporter((status) => {
                runHandle.update(step, {
                  phase: 'tool',
                  tool: { ...identity, activity: status.activity, detail: status.detail },
                  progress: status.progress,
                })
              })
              let outcome: CallOutcome
              // 传给工具的是纯执行上下文；toolReporter 的节流与 dispose 是循环的通道细节，不外泄。
              const execution: ToolExecution = {
                sessionId: session.id,
                agentId,
                report: toolReporter.report,
                signal: runHandle.signal,
              }
              try {
                outcome = await invokeCall(call, tool, sentNames, execution)
              } finally {
                // 停表：否则节流定时器可能在本轮结束后还广播过期状态。
                toolReporter.dispose()
              }
              record({
                step,
                type: 'tool/result',
                callId: call.id,
                name: call.name,
                ...outcome,
              })
              // 工具产物（生成的图片等）可能很贵且不可复得：结果一出内存就立刻写盘，
              // 不等下一个检查点——进程被重启时最多丢内存里最后一条，不丢整批成果。
              await checkpoint.commit(session, 'tool-outcome')
            }
          }

          // 预算内每一步都以文本或违约收尾，只可能在 maxSteps < 1 时走到这里（注册表已校验为正整数）。
          throw new Error('react: maxSteps 必须 >= 1，循环未执行')
        } catch (error) {
          // 用户取消不是失败：记一条中止事实后正常收尾；其余异常原样上抛。
          if (!runHandle.signal.aborted) throw error
          const text = '已停止本轮任务。'
          record({ step: currentStep, type: 'run/aborted', reason: 'user-abort', text })
          await checkpoint.commit(session, 'turn-finished')
          return text
        } finally {
          runHandle.end()
        }
      },
    }))
  },
}

// —— 辅助 ——

/** 一次工具调用的结局：三种失败来源与一种成功，统一成 tool/result 的载荷。 */
interface CallOutcome {
  ok: boolean
  content: string
  data?: Record<string, unknown>
}

/**
 * 执行一次工具调用。调用方只管落库，不必在每个失败分支里重复 append。
 * 未知名 → 直接失败；未激活 → 回灌激活指引（发现协议）；执行抛错 → 记失败。
 */
async function invokeCall(
  call: { id: string; name: string; args: Record<string, unknown> },
  tool: Tool | undefined,
  sentNames: ReadonlySet<string>,
  execution?: ToolExecution,
): Promise<CallOutcome> {
  if (tool === undefined) return { ok: false, content: `未知工具：${call.name}` }
  if (!sentNames.has(call.name)) {
    return {
      ok: false,
      content: `工具 ${call.name} 未在本轮激活，不能直接调用。先调用 ${QUERY_CAPABILITIES_TOOL_NAME} 查询并激活，再调用。`,
    }
  }

  try {
    // 通用执行：文本进 content，结构化副产物进 data，原样记录，不认识具体工具。
    const raw = await tool.run(call.args, execution)
    // 纯文本无法表达否定，视为成功；对象结果以工具自报的 ok 为准（缺省成功）。
    if (typeof raw === 'string') return { ok: true, content: raw }
    const ok = raw.ok ?? true
    return raw.data === undefined
      ? { ok, content: raw.content }
      : { ok, content: raw.content, data: raw.data }
  } catch (error) {
    // 用户取消不是工具失败：抛给循环按 run/aborted 收尾，不记成一次失败的工具结果。
    if (execution?.signal?.aborted === true) throw error
    // 剥掉 "Error:" / "ModelConfigError:" 之类的类名前缀，只给模型可读消息。
    return { ok: false, content: errorMessage(error) }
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
