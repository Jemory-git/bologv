/** ReAct 与 PAE 共用的调用执行链：审批、运行态、工具/动作分发、结果落盘与移交结算。 */

import { errorMessage } from '@pkg/errors'
import { APPROVAL_DENIED_NOTICE, type ApprovalService } from '@pkg/approval/types.ts'
import {
  QUERY_CAPABILITIES_TOOL_NAME,
  createApprovalWait,
  type Tool,
  type ToolExecution,
} from '@pkg/tools'

import type { CheckpointService, ProtectionSnapshot, Session, SessionPayload } from '@pkg/session'
import type { AgentAction, LoopOutcome, RunHandle, RunStatusPatch } from './types.ts'
import { createToolReporter } from './report.ts'

export interface CallSpec {
  id: string
  name: string
  args: Record<string, unknown>
}

interface CallBatchContext {
  session: Session
  agentId: string
  step: number
  tools: readonly Tool[]
  actions?: readonly AgentAction[]
  sentNames: ReadonlySet<string>
  record: (payload: SessionPayload) => void
  runHandle: RunHandle
  approval: ApprovalService
  checkpoint: CheckpointService
  /** PAE 在工具状态上叠加的计划进度；ReAct 不传。 */
  plan?: RunStatusPatch['plan']
}

type CallOutcome =
  | { kind: 'tool'; ok: boolean; content: string; data?: Record<string, unknown>; durationMs: number; protection?: ProtectionSnapshot }
  | { kind: 'handoff'; to: string; content: string; reason?: string; durationMs: number; protection?: ProtectionSnapshot }

type HandoffOutcome = Extract<LoopOutcome, { kind: 'handoff' }>

/**
 * 记录并执行同一模型步骤的调用。parallel 保留 ReAct 的并行/allSettled 语义，
 * serial 保留 PAE 的逐项执行、逐项落盘语义；普通动作结果继续回灌，移交结果终止本轮。
 */
export async function executeCallBatch(
  calls: readonly CallSpec[],
  context: CallBatchContext,
  mode: 'parallel' | 'serial',
): Promise<HandoffOutcome | null> {
  const { step, record, runHandle } = context
  const actionMap = new Map((context.actions ?? []).map((action) => [action.name, action]))

  for (const call of calls) {
    record({ step, type: 'tool/call', callId: call.id, name: call.name, args: call.args })
  }
  runHandle.signal.throwIfAborted()

  // 独占动作（当前为移交）必须单独一步；整批写失败结果，让模型在下一步重新发起。
  if (calls.some((call) => actionMap.get(call.name)?.exclusive === true) && calls.length > 1) {
    for (const call of calls) {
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
    await context.checkpoint.commit(context.session, 'tool-outcome')
    return null
  }

  if (mode === 'serial') {
    for (const call of calls) {
      runHandle.signal.throwIfAborted()
      const outcome = await executeCall(call, context, actionMap.get(call.name))
      const handoff = await commitCallOutcome(call, outcome, context)
      if (handoff !== null) return handoff
    }
    return null
  }

  const settled = await Promise.allSettled(calls.map((call) => executeCall(call, context, actionMap.get(call.name))))
  for (let index = 0; index < calls.length; index += 1) {
    const call = calls[index]!
    const outcome = settled[index]!
    if (outcome.status === 'fulfilled') {
      const handoff = await commitCallOutcome(call, outcome.value, context)
      if (handoff !== null) return handoff
    } else if (!runHandle.signal.aborted) {
      throw outcome.reason
    }
  }
  runHandle.signal.throwIfAborted()
  return null
}

async function executeCall(
  call: CallSpec,
  context: CallBatchContext,
  action: AgentAction | undefined,
): Promise<CallOutcome> {
  const { session, agentId, step, record, runHandle, approval } = context
  const tool = context.tools.find((candidate) => candidate.name === call.name)
  const identity = { callId: call.id, name: call.name, uiName: action?.uiName ?? tool?.uiName ?? call.name }
  const planPatch = context.plan === undefined ? {} : { plan: context.plan }
  const approvalWait = createApprovalWait()
  const setWaiting = (waiting: boolean): void => {
    approvalWait.setWaiting(waiting)
    runHandle.update(step, {
      phase: 'tool',
      tool: { ...identity, awaiting: approvalWait.state.isWaiting() },
      ...planPatch,
    })
  }

  runHandle.update(step, { phase: 'tool', tool: identity, ...planPatch })
  const reporter = createToolReporter((status) => {
    runHandle.update(step, {
      phase: 'tool',
      tool: { ...identity, activity: status.activity, detail: status.detail, progress: status.progress },
      ...planPatch,
    })
  })
  const execution: ToolExecution = {
    sessionId: session.id,
    agentId,
    report: reporter.report,
    signal: runHandle.signal,
    callId: call.id,
    step,
    record,
    setWaiting,
    approvalWait: approvalWait.state,
  }

  try {
    // 只给真正会执行的工具送审；动作、未知与未激活工具不产生审批卡。
    if (action === undefined && tool !== undefined && context.sentNames.has(call.name)) {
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
        return {
          kind: 'tool',
          ok: false,
          content: APPROVAL_DENIED_NOTICE,
          durationMs: 0,
          ...(protection !== undefined ? { protection } : {}),
        }
      }
      const outcome = await invokeCall(call, tool, action, context.sentNames, execution)
      return protection === undefined ? outcome : { ...outcome, protection }
    }
    return await invokeCall(call, tool, action, context.sentNames, execution)
  } finally {
    reporter.dispose()
  }
}

/** 结果先落盘再返回移交，保证接手方读到完整的 tool_call/tool_result 往返。 */
async function commitCallOutcome(
  call: CallSpec,
  outcome: CallOutcome,
  context: CallBatchContext,
): Promise<HandoffOutcome | null> {
  const { step, record } = context
  if (outcome.kind === 'handoff') {
    record({
      step,
      type: 'tool/result',
      callId: call.id,
      name: call.name,
      ok: true,
      content: outcome.content,
      durationMs: outcome.durationMs,
    })
    await context.checkpoint.commit(context.session, 'tool-outcome')
    return {
      kind: 'handoff',
      to: outcome.to,
      content: outcome.content,
      ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
    }
  }

  record({
    step,
    type: 'tool/result',
    callId: call.id,
    name: call.name,
    ok: outcome.ok,
    content: outcome.content,
    ...(outcome.data !== undefined ? { data: outcome.data } : {}),
    durationMs: outcome.durationMs,
    ...(outcome.protection !== undefined ? { protection: outcome.protection } : {}),
  })
  await context.checkpoint.commit(context.session, 'tool-outcome')
  return null
}

/** 动作优先于工具；工具错误转成失败结果，取消错误继续抛给循环收尾。 */
async function invokeCall(
  call: CallSpec,
  tool: Tool | undefined,
  action: AgentAction | undefined,
  sentNames: ReadonlySet<string>,
  execution: ToolExecution,
): Promise<CallOutcome> {
  const startedAt = Date.now()
  const elapsed = (): number => Date.now() - startedAt

  if (action !== undefined) {
    try {
      const outcome = await action.run(call.args)
      if (outcome.kind === 'result') {
        return {
          kind: 'tool',
          ok: outcome.ok ?? true,
          content: outcome.content,
          ...(outcome.data !== undefined ? { data: outcome.data } : {}),
          durationMs: elapsed(),
        }
      }
      return {
        kind: 'handoff',
        to: outcome.to,
        content: outcome.content,
        ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
        durationMs: elapsed(),
      }
    } catch (error) {
      if (execution.signal?.aborted === true) throw error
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
    const raw = await tool.run(call.args, execution)
    if (typeof raw === 'string') return { kind: 'tool', ok: true, content: raw, durationMs: elapsed() }
    const ok = raw.ok ?? true
    return raw.data === undefined
      ? { kind: 'tool', ok, content: raw.content, durationMs: elapsed() }
      : { kind: 'tool', ok, content: raw.content, data: raw.data, durationMs: elapsed() }
  } catch (error) {
    if (execution.signal?.aborted === true) throw error
    return { kind: 'tool', ok: false, content: errorMessage(error), durationMs: elapsed() }
  }
}
