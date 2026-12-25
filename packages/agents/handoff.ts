/**
 * handoff 动作：把当前会话移交给另一个 agent 接手。
 *
 * 不是工具——不进工具表、不受禁用 / 收藏 / 发现机制支配，由编排层按 run 注入。
 * 模型侧仍以 tool_call 发起，差别在执行结果的解释：它终止本轮，而不是回灌给模型继续推理。
 *
 * 目标集 = 全部已注册 agent 排除自身，与入口能力、委托能力无关：
 * 移交是一等编排能力，不该被别的能力位限制。
 */

import type { AgentAction } from '@pkg/loop'
import type { AgentDefinition } from './types.ts'

export const HANDOFF_ACTION_NAME = 'handoff_to_agent'

/** 构建本轮可用的移交动作；没有可移交对象时返回 undefined（不注入，空 enum 是非法 schema）。 */
export function createHandoffAction(input: {
  currentAgentId: string
  agents: readonly AgentDefinition[]
}): AgentAction | undefined {
  const targets = input.agents.filter((agent) => agent.id !== input.currentAgentId)
  if (targets.length === 0) return undefined

  const catalog = targets.map((agent) => `- ${agent.id}（${agent.name}）：${agent.description}`).join('\n')
  return {
    name: HANDOFF_ACTION_NAME,
    uiName: '移交',
    exclusive: true,
    description: `把当前会话移交给更合适的 agent 接手，由它继续完成当前任务。
可用目标：
${catalog}
判据（决定性）：逐一比对各目标的职责与当前任务，只要存在明显更匹配的 agent，就必须移交——即使你自己的通用工具也能做出结果。
不要用通用能力拼凑专业交付物的替代品：视觉设计、深度调研这类有专属 agent 的领域，交给对应 agent 才是正解。
不要先自己试一轮再移交：移交发生在第一步，而不是失败之后的退路。
移交后本会话由对方接手，你不再参与本轮；历史原样保留，对方能看到完整上下文。移交必须单独发起，不能与其它调用同批。`,
    parameters: {
      type: 'object',
      properties: {
        agentId: {
          type: 'string',
          enum: targets.map((agent) => agent.id),
          description: '接手方 id，取自上方目录。',
        },
        reason: {
          type: 'string',
          description: '交接原因与需要对方注意的事项；会随移交结果写入历史，接手方可见。',
        },
      },
      required: ['agentId'],
    },
    async run(args) {
      const to = typeof args.agentId === 'string' ? args.agentId : ''
      const target = targets.find((agent) => agent.id === to)
      if (target === undefined) throw new Error(`未知的移交目标：${to}`)
      const reason = typeof args.reason === 'string' ? args.reason.trim() : ''
      // 移交说明同时写进结果正文：接手方从历史里的 tool/result 就能读到任务背景，
      // 不必依赖上一条用户消息去猜。agent/handoff 事件只作编排事实，不进模型投影。
      return {
        kind: 'handoff',
        to: target.id,
        content: reason === ''
          ? `已移交给「${target.name}」，本会话由它继续。`
          : `已移交给「${target.name}」，本会话由它继续。\n移交说明：${reason}`,
        ...(reason !== '' ? { reason } : {}),
      }
    },
  }
}
