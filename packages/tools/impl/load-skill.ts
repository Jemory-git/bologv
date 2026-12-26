/**
 * load_skill —— skill 展开元工具。
 *
 * skill 目录（名字 + 一句话）常驻 system prompt，正文只在命中时展开：
 * 这是「元数据 → 正文」的渐显，避免把全部方法说明塞进每轮 context。
 *
 * 与 query_capabilities 的分工：
 *   - query_capabilities 解决「有哪些工具」，下发的是 schema；
 *   - load_skill 解决「这件事怎么做」，下发的是步骤。
 *
 * skill 数据由 agent 包提供、组合根注入 ctx.skills；本文件不认识任何具体 skill。
 * 可见范围按本次执行的 agent 收窄：别的 agent 的私有 skill 既加载不到，也不会出现在报错列表里。
 */

import { LOAD_SKILL_TOOL_NAME, type ToolFactory } from '../types.ts'

export const loadSkill: ToolFactory = (ctx) => ({
  name: LOAD_SKILL_TOOL_NAME,
  uiName: '加载 skill',
  description:
    '展开一个 skill 的完整说明（适用场景、操作步骤、判断标准）。skill 目录中列出但尚未展开的 skill，在需要按其流程完成任务时先调用本工具；已展开过的 skill 正文已在 context 中，不要重复调用。',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'skill 名，取自 skill 目录，如 "weekly-report"。',
      },
    },
    required: ['name'],
  },
  // 框架级约束：skill 目录每轮可见，本工具必须同时可调用，否则模型会「看得到却调不了」。
  disableable: false,
  favoriteEditable: false,
  fixedFavorite: true,
  run(args, execution) {
    const name = typeof args.name === 'string' ? args.name.trim() : ''
    const catalog = ctx.skills
    if (catalog === undefined) return { ok: false, content: '当前环境没有可用的 skill。' }
    if (execution === undefined) return { ok: false, content: '缺少执行上下文，无法确定本次运行的 agent。' }

    // 可见性规则在 skill 域：这里只拿本 agent 的视图，不自己判断归属。
    const visible = catalog.forAgent(execution.agentId)

    const skill = visible.get(name)
    if (skill !== undefined) return { ok: true, content: `# skill：${skill.name}\n\n${skill.body}` }

    const names = visible.list().map((item) => item.name)
    return {
      ok: false,
      content: names.length > 0
        ? `未找到 skill「${name}」。可用 skill：${names.join('、')}。`
        : `未找到 skill「${name}」。当前没有可用 skill。`,
    }
  },
})
