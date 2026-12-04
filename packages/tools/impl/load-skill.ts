/**
 * load_skill —— 技能展开元工具。
 *
 * 技能目录（名字 + 一句话）常驻 system prompt，正文只在命中时展开：
 * 这是「元数据 → 正文」的渐显，避免把全部方法说明塞进每轮 context。
 *
 * 与 query_capabilities 的分工：
 *   - query_capabilities 解决「有哪些工具」，下发的是 schema；
 *   - load_skill 解决「这件事怎么做」，下发的是步骤。
 *
 * 技能数据由 agent 包提供、组合根注入 ctx.skills；本文件不认识任何具体技能。
 */

import { LOAD_SKILL_TOOL_NAME, type ToolFactory } from '../types.ts'

export const loadSkill: ToolFactory = (ctx) => ({
  name: LOAD_SKILL_TOOL_NAME,
  uiName: '加载技能',
  description:
    '展开一个技能的完整说明（适用场景、操作步骤、判断标准）。技能目录中列出但尚未展开的技能，在需要按其流程完成任务时先调用本工具；已展开过的技能正文已在 context 中，不要重复调用。',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: '技能名，取自技能目录，如 "weekly-report"。',
      },
    },
    required: ['name'],
  },
  // 框架级约束：技能目录每轮可见，本工具必须同时可调用，否则模型会「看得到却调不了」。
  disableable: false,
  favoriteEditable: false,
  fixedFavorite: true,
  run(args) {
    const name = typeof args.name === 'string' ? args.name.trim() : ''
    const catalog = ctx.skills
    if (catalog === undefined) return '当前环境没有可用的技能。'

    const skill = catalog.get(name)
    if (skill !== undefined) return `# 技能：${skill.name}\n\n${skill.body}`

    const names = catalog.list().map((item) => item.name)
    return names.length > 0
      ? `未找到技能「${name}」。可用技能：${names.join('、')}。`
      : `未找到技能「${name}」。当前没有可用技能。`
  },
})
