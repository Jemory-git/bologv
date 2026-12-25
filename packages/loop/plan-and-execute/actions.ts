/** PAE 的计划编排动作：模型显式创建计划、开始计划项并记录完成结果。 */

import { projectPlans, replayPlan } from '@pkg/session'

import type { ReasoningMeta, Session, SessionPayload } from '@pkg/session'
import type { ActionOutcome, AgentAction } from '../types.ts'

interface PlanActionRuntime {
  session: Session
  record: (payload: SessionPayload) => void
  step: () => number
  reasoning: () => ReasoningMeta | undefined
}

interface PlanItemInput {
  id: string
  title: string
  goal: string
  dependencies: string[]
}

export function createPlanActions(runtime: PlanActionRuntime): AgentAction[] {
  return [
    {
      name: 'create_plan',
      uiName: '创建计划',
      description:
        '创建一份新的执行计划。任务需要多个可核验步骤、且现有计划不适用于当前目标时调用；简单问答或少量工具调用即可完成的任务不要创建。本调用只记录计划，不会自动开始计划项，也不会结束本轮。计划会跨轮保留，后续可继续推进。',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            minItems: 1,
            description: '按计划顺序排列的执行项。每项只描述一个可独立核验的子目标，不要把最终答复单独列为一项。',
            items: {
              type: 'object',
              properties: {
                id: {
                  type: 'string',
                  description: '当前计划内唯一且稳定的计划项标识，如 item-1；依赖引用与后续状态操作都使用它。',
                },
                title: { type: 'string', description: '面向用户的简短计划项标题。' },
                goal: { type: 'string', description: '可核验的完成判据，说明需要取得什么结果才算完成。' },
                dependencies: {
                  type: 'array',
                  items: { type: 'string' },
                  uniqueItems: true,
                  description: '必须先完成的其他计划项 id；没有前置依赖时使用空数组。',
                },
              },
              required: ['id', 'title', 'goal', 'dependencies'],
            },
          },
        },
        required: ['items'],
      },
      run(args) {
        const items = parseItems(args.items)
        const planId = `plan-${projectPlans(runtime.session.events()).plans.length + 1}`
        const reasoning = runtime.reasoning()
        runtime.record({
          type: 'plan/created',
          planId,
          step: runtime.step(),
          items,
          ...(reasoning !== undefined ? { reasoning } : {}),
        })
        return actionResult(`已创建计划 ${planId}，共 ${items.length} 项。`)
      },
    },
    {
      name: 'start_plan_item',
      uiName: '开始计划项',
      description:
        '把一个待执行计划项显式标记为进行中。准备实际推进该项时调用，每项只开始一次；已经开始的项在后续轮次直接续做，不要重复开始。所有依赖项必须已完成，同一份计划不能同时有多个进行中项。本调用只改变计划状态，不会完成计划项或结束本轮。',
      parameters: {
        type: 'object',
        properties: {
          planId: { type: 'string', description: 'create_plan 返回的计划 id。' },
          itemId: { type: 'string', description: '要开始的计划项 id。' },
        },
        required: ['planId', 'itemId'],
      },
      run(args) {
        const planId = requiredString(args.planId, 'planId')
        const itemId = requiredString(args.itemId, 'itemId')
        const state = requirePlan(runtime.session, planId)
        if (state.aborted !== null) throw new Error(`计划 ${planId} 已中止，不能开始新计划项。`)
        const item = state.items.find((candidate) => candidate.id === itemId)
        if (item === undefined) throw new Error(`计划 ${planId} 中不存在计划项 ${itemId}。`)
        if (item.status !== 'pending') {
          throw new Error(`计划项 ${itemId} 当前状态为 ${item.status}，只能开始 pending 项。`)
        }
        const running = state.items.find((candidate) => candidate.status === 'running')
        if (running !== undefined) {
          throw new Error(`计划项 ${running.id} 仍在进行中；先结束该项，再开始其他项。`)
        }
        const unmet = item.dependencies.filter((dependencyId) =>
          state.items.find((candidate) => candidate.id === dependencyId)?.status !== 'done',
        )
        if (unmet.length > 0) throw new Error(`计划项 ${itemId} 的依赖尚未完成：${unmet.join('、')}。`)

        runtime.record({ type: 'plan/item-started', planId, itemId })
        return actionResult(`已开始计划项 ${itemId}「${item.title}」。`)
      },
    },
    {
      name: 'finish_plan_item',
      uiName: '结束计划项',
      description:
        '把当前进行中的计划项显式标记为完成或失败，并记录结论或受阻原因。取得可核验结果后如实结束该项；普通文本答复不会替代本调用，也不会自动完成计划项。本调用会回灌结果供继续推理，不会结束本轮。',
      parameters: {
        type: 'object',
        properties: {
          planId: { type: 'string', description: '计划项所属的计划 id。' },
          itemId: { type: 'string', description: '要结束的进行中计划项 id。' },
          status: {
            type: 'string',
            enum: ['done', 'failed'],
            description: 'done 表示目标已达成；failed 表示目标未达成或无法继续。',
          },
          conclusion: {
            type: 'string',
            description: 'status 为 done 时必填。概括实际产出的结论、证据与关键路径，供后续步骤和最终答复使用。',
          },
          reason: {
            type: 'string',
            description: 'status 为 failed 时必填。说明受阻原因和已尝试的方法。',
          },
        },
        required: ['planId', 'itemId', 'status'],
      },
      run(args) {
        const planId = requiredString(args.planId, 'planId')
        const itemId = requiredString(args.itemId, 'itemId')
        const state = requirePlan(runtime.session, planId)
        const item = state.items.find((candidate) => candidate.id === itemId)
        if (item === undefined) throw new Error(`计划 ${planId} 中不存在计划项 ${itemId}。`)
        if (item.status !== 'running') {
          throw new Error(`计划项 ${itemId} 当前状态为 ${item.status}，只能结束 running 项。`)
        }
        if (args.status !== 'done' && args.status !== 'failed') {
          throw new Error('status 只能是 done 或 failed。')
        }

        if (args.status === 'done') {
          const conclusion = requiredString(args.conclusion, 'conclusion')
          runtime.record({ type: 'plan/item-finished', planId, itemId, status: 'done', conclusion })
          return actionResult(`计划项 ${itemId} 已完成，结论已记录。`)
        }

        const reason = requiredString(args.reason, 'reason')
        runtime.record({ type: 'plan/item-finished', planId, itemId, status: 'failed', reason })
        return actionResult(`计划项 ${itemId} 已标记为失败，原因已记录。`)
      },
    },
  ]
}

function parseItems(value: unknown): PlanItemInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('items 必须是非空数组。')
  const items = value.map((raw, index): PlanItemInput => {
    if (typeof raw !== 'object' || raw === null) throw new Error(`items[${index}] 必须是对象。`)
    const item = raw as Record<string, unknown>
    if (!Array.isArray(item.dependencies) || item.dependencies.some((dependency) => typeof dependency !== 'string')) {
      throw new Error(`items[${index}].dependencies 必须是字符串数组。`)
    }
    return {
      id: requiredString(item.id, `items[${index}].id`),
      title: requiredString(item.title, `items[${index}].title`),
      goal: requiredString(item.goal, `items[${index}].goal`),
      dependencies: item.dependencies.map((dependency) => requiredString(dependency, `items[${index}].dependencies`)),
    }
  })

  const ids = new Set<string>()
  for (const item of items) {
    if (ids.has(item.id)) throw new Error(`计划项 id 重复：${item.id}。`)
    ids.add(item.id)
  }
  for (const item of items) {
    const unknown = item.dependencies.filter((dependency) => !ids.has(dependency))
    if (unknown.length > 0) throw new Error(`计划项 ${item.id} 引用了不存在的依赖：${unknown.join('、')}。`)
  }
  return items
}

function requirePlan(session: Session, planId: string) {
  const state = replayPlan(session.events(), planId)
  if (state === null) throw new Error(`未知计划：${planId}。`)
  return state
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${name} 必须是非空字符串。`)
  return value.trim()
}

function actionResult(content: string): ActionOutcome {
  return { kind: 'result', content }
}
