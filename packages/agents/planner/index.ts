/** 规划助手：多步拆解 + 逐项执行，使用 plan-and-execute 编排；可被 handoff 接手。 */
import { PAE_LOOP_KIND } from '@pkg/loop'
import type { AgentDefinition } from '../types.ts'
import { buildSystemPrompt } from './prompts/index.ts'
import { plannerSkillSources } from './skills/index.ts'

export const plannerAgent: AgentDefinition = {
  id: 'planner',
  name: '规划助手',
  description: '多步拆解 + 逐项执行，适合深度调研、长文档产出、系统性分析',
  loopKind: PAE_LOOP_KIND,
  maxSteps: 100,
  buildPrompt: buildSystemPrompt,
  skillSources: plannerSkillSources,
}

export * from './prompts/index.ts'
