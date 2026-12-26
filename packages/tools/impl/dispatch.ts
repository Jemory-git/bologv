/**
 * dispatch_agent —— 执行器委托工具。
 *
 * 薄工厂：执行器目录与使用时机纪律渲染进 description（模型据此判断是否委托），
 * 执行透传本次运行的会话身份调 ctx.dispatch，子会话 id 经 data 供 UI 下钻。
 * 框架级常驻：与 query_capabilities 同 precedent，用户不可禁用或改 favorite。
 */

import {
  CHILD_SESSION_DATA_KEY,
  DISPATCH_AGENT_TOOL_NAME,
  type ToolFactory,
} from '../types.ts'

export const dispatchAgent: ToolFactory = (ctx) => {
  const executors = ctx.dispatch?.executors() ?? []
  const catalog = executors.map((e) => `- ${e.id}（${e.name}）：${e.description}`).join('\n')

  return {
    name: DISPATCH_AGENT_TOOL_NAME,
    uiName: '委托执行器',
    description:
      executors.length === 0
        ? '委托执行器 agent 处理深度任务。当前没有可用执行器，不要调用本工具。'
        : `把深度任务委托给执行器 agent：它在独立子会话里完整运行，结束后返回最终报告，过程细节不占用本会话上下文。
可用执行器：
${catalog}
使用时机（优先级）：凡需要多轮「取证→判断→再取证」的开放式深度任务——深度调研、系统性分析、长报告产出、批量内容理解与提取（如逐图识别/OCR 后归纳）——委托执行器是首选，不要自己逐步执行，也不要用 execute_code 代替。判据看任务性质：需要开放式理解、判断与综合就委托，即便能用代码循环调用工具完成也不要用 execute_code 代替；只有逻辑可预先写定的确定性数据/文件处理（清洗、聚合、格式转换、批量读写）才用 execute_code。
单步取证（读一个文件、跑一条命令）、简单问答、闲聊、追问澄清直接自己完成，不要调用本工具。
task 必须自包含：执行器看不到本会话历史，把背景、目标、已知信息与交付要求写完整；委托后如实转述报告，不要重复执行器已做的工作。`,
    parameters: {
      type: 'object',
      properties: {
        agentId: {
          type: 'string',
          enum: executors.map((e) => e.id),
          description: '执行器 id，取自上方目录。',
        },
        task: {
          type: 'string',
          description: '交给执行器的完整任务描述：背景、目标、已知信息与交付要求。执行器看不到本会话历史，任务必须自包含。',
        },
      },
      required: ['agentId', 'task'],
    },
    // 框架级约束：始终启用、强制 favorite（每轮必带），用户不可禁用或改 favorite。
    disableable: false,
    favoriteEditable: false,
    fixedFavorite: true,
    async run(args, execution) {
      if (ctx.dispatch === undefined) return { ok: false, content: '没有可用的执行器委托能力。' }
      if (execution === undefined) return { ok: false, content: '缺少执行上下文，无法确定本次运行的会话。' }
 
      const agentId = typeof args.agentId === 'string' ? args.agentId : ''
      const task = typeof args.task === 'string' ? args.task.trim() : ''

      if (task === '') return { ok: false, content: 'task 不能为空。' }

      const result = await ctx.dispatch.dispatch({
        agentId,
        task,
        parentSessionId: execution.sessionId,
        report: execution.report,
        signal: execution.signal,
      })

      return {
        ok: result.ok,
        content: result.content,
        ...(result.childSessionId !== null
          ? { data: { [CHILD_SESSION_DATA_KEY]: result.childSessionId, agentId } }
          : {}),
      }
    },
  }
}
