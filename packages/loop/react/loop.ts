/**
 * ReAct 循环：请求 → 工具 → 回灌。
 *
 * 工具下发策略：
 *   - favorite（用户标记常用，含强制 favorite 的 query_capabilities）每轮必带
 *   - 会话 discovered：从本会话事件投影累积（tool/result.data.discoveredTools），
 *     跨轮持久、会话隔离、重启可恢复——不在单例里持有跨会话状态
 *   - MAX_SEND_TOOLS 暂设极大值，不截断
 *   - 执行门禁：只执行本轮已下发的工具，未下发的调用回灌激活指引——
 *     「模型可调用 ⟺ 本轮已下发」，与发现协议保持一致
 *
 * 工具执行完全通用：run 返回 string 或 {content, data}，原样记入 tool/result，
 * 不认识任何具体工具；发现等结构化副产物由投影消费。
 *
 * 轮次与步：一次 run 分配一个 turn（接在日志最后一条之后），轮内每次模型请求推进一个 step，
 * 本轮所有事件都带上这两个编号。maxSteps 是「可调用工具的步数」：用尽后本步的工具调用不执行、
 * 以失败结果回灌，再追加一次无工具请求收尾，保证本轮一定以文本结束。
 *
 * 本插件向 LoopRegistry 注册 'react'，不 provide 同名服务——同一容器可并存多种循环。
 */

import { errorMessage } from '@pkg/errors'
import type { PluginObject } from '@pkg/cordis'
import {
  CHECKPOINT_SERVICE_NAME,
  SESSION_MANAGER_SERVICE_NAME,
  type CheckpointService,
  type ReasoningMeta,
  type ReferenceMeta,
  type SessionEvent,
  type SessionManager,
  type SessionPayload,
} from '@pkg/session'
import { LLM_SERVICE_NAME } from '@pkg/models/language/types.ts'
import type { ChatMessage, LLMResult, LLMService } from '@pkg/models/language/types.ts'
import { DISCOVERED_TOOLS_DATA_KEY, QUERY_CAPABILITIES_TOOL_NAME, TOOL_REGISTRY_SERVICE_NAME, type Tool, type ToolRegistry } from '@pkg/tools'
import {
  LOOP_REGISTRY_SERVICE_NAME,
  RA_LOOP_KIND,
  type ImageEmbedResolver,
  type LoopRegistry,
} from '../types.ts'
import { toChatMessages } from './projection.ts'

// 暂不截断下发工具数量；保留接缝，未来需要时再调小。
const MAX_SEND_TOOLS = Number.MAX_SAFE_INTEGER

export const raLoopPlugin: PluginObject = {
  name: 'ra-loop',
  inject: [LLM_SERVICE_NAME, TOOL_REGISTRY_SERVICE_NAME, SESSION_MANAGER_SERVICE_NAME, CHECKPOINT_SERVICE_NAME, LOOP_REGISTRY_SERVICE_NAME],
  apply(ctx, config) {
    const llmService = ctx.require<LLMService>(LLM_SERVICE_NAME)
    const toolRegistry = ctx.require<ToolRegistry>(TOOL_REGISTRY_SERVICE_NAME)
    const sessionManager = ctx.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
    // 落盘是耐用性契约，不是可选增强：缺失时 boot 直接失败，绝不让三个安全点静默失效。
    const checkpoint = ctx.require<CheckpointService>(CHECKPOINT_SERVICE_NAME)
    const loops = ctx.require<LoopRegistry>(LOOP_REGISTRY_SERVICE_NAME)
    const resolveImageEmbeds = config?.resolveImageEmbeds as ImageEmbedResolver | undefined

    ctx.effect(loops.register(RA_LOOP_KIND, {
      async run(input, context) {
        const { modelRef, maxSteps, buildSystemPrompt } = context
        const session = sessionManager.active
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

        const allTools = toolRegistry.list()
        const favoriteToolNames = new Set(allTools.filter((t) => toolRegistry.isFavorite(t.name)).map((t) => t.name))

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

        // 不设循环条件：工具步用尽后的收尾请求（step > maxSteps）必然 return。
        for (let step = 1; ; step += 1) {
          // 收尾请求不再下发任何工具；catalog 也清空，避免 prompt 出现无法兑现的「需先激活」。
          const closing = step > maxSteps
          // 安全点：请求模型之前保证历史已落盘。
          await checkpoint.commit(session, 'request-context')

          const events = session.events()

          // 本会话已激活的工具（事件投影，累积）；与启用注册表取交集，排除已在 favorite 的。
          const discovered = projectDiscovered(events)
          const favoriteTools = allTools.filter((t) => favoriteToolNames.has(t.name))
          const discoveredTools = allTools.filter((t) => discovered.has(t.name) && !favoriteToolNames.has(t.name))
          const sendList = closing
            ? []
            : [...favoriteTools, ...discoveredTools].slice(0, MAX_SEND_TOOLS)
          const sentNames = new Set(sendList.map((t) => t.name))

          // A 方案：static + dynamic 并入一条 system 消息，置于历史之前。
          const history = toChatMessages(events, imageEmbeds)
          const prompt = buildSystemPrompt?.({ callable: sendList, catalog: closing ? [] : allTools })
          const messages: ChatMessage[] = prompt === undefined
            ? history
            : [{ role: 'system', content: `${prompt.static}\n\n${prompt.dynamic}` }, ...history]

          const result: LLMResult = await llmService.chat({
            messages,
            tools: sendList.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            })),
            modelRef,
          })

          if (result.kind === 'text') {
            const reasoning = await saveReasoning(step, result.reasoning)
            record({
              step,
              type: 'assistant/message',
              text: result.text,
              ...(reasoning !== undefined ? { reasoning } : {}),
              ...(result.providerState !== undefined ? { providerState: result.providerState } : {}),
            })
            await checkpoint.commit(session, 'turn-finished')
            return result.text
          }

          // 收尾请求已无工具可用，模型仍返回调用属于异常：不执行，记一条中止事件（非 assistant 回复）。
          if (closing) {
            const text = `已达到最大推理步数（${maxSteps}），本轮中止。可以继续发送消息让我接着处理。`
            record({ step, type: 'run/aborted', reason: 'max-steps', text })
            await checkpoint.commit(session, 'turn-finished')
            return text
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
              ...(reasoning !== undefined ? { reasoning } : {}),
              ...(result.providerState !== undefined ? { providerState: result.providerState } : {}),
            })
          }

          // 先记录本轮所有调用（投影合并为一条 assistant.tool_calls），再逐个执行回灌结果。
          for (const call of result.calls) {
            record({ step, type: 'tool/call', callId: call.id, name: call.name, args: call.args })
          }

          // 工具步用尽：本步调用不执行，以失败结果回灌；下一轮无工具请求据此收尾。
          const budgetExhausted = step === maxSteps
          for (const call of result.calls) {
            const outcome: CallOutcome = budgetExhausted
              ? {
                  ok: false,
                  content: `已达到最大推理步数（${maxSteps}），该工具未执行。请基于已有信息直接给出结论。`,
                }
              : await invokeCall(call, allTools.find((t) => t.name === call.name), sentNames)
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
    const raw = await tool.run(call.args)
    if (typeof raw === 'string') return { ok: true, content: raw }
    return raw.data === undefined
      ? { ok: true, content: raw.content }
      : { ok: true, content: raw.content, data: raw.data }
  } catch (error) {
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

/** 收集历史中出现过的引用，按路径去重并保持首次出现顺序。 */
function collectReferences(events: readonly SessionEvent[]): ReferenceMeta[] {
  const seen = new Set<string>()
  const references: ReferenceMeta[] = []
  for (const event of events) {
    if (event.type !== 'user/message' || event.references === undefined) continue
    for (const reference of event.references) {
      if (seen.has(reference.path)) continue
      seen.add(reference.path)
      references.push(reference)
    }
  }
  return references
}
