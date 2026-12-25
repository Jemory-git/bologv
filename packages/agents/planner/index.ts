/** 规划助手：通用任务处理 + 按需计划，使用 plan-and-execute 编排；可被 handoff 接手。 */
import { PAE_LOOP_KIND } from '@pkg/loop'
import type { AgentDefinition } from '../types.ts'
import { buildSystemPrompt } from './prompts/index.ts'
import { plannerSkillSources } from './skills/index.ts'

export const plannerAgent: AgentDefinition = {
  id: 'planner',
  name: '规划助手',
  description: '通用任务处理，可按需制定并跨轮推进计划，适合深度调研、长文档产出与系统性分析',
  loopKind: PAE_LOOP_KIND,
  maxSteps: 100,
  buildPrompt: buildSystemPrompt,
  skillSources: plannerSkillSources,
}

export * from './prompts/index.ts'
