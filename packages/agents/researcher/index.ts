/** 调研专家：执行器 agent，由对话 agent 经 dispatch_agent 委托，使用 plan-and-execute 编排。 */
import { PAE_LOOP_KIND } from '@pkg/loop'
import type { AgentDefinition } from '../types.ts'
import { buildSystemPrompt } from './prompts/index.ts'
import { researcherSkillSources } from './skills/index.ts'

export const researcherAgent: AgentDefinition = {
  id: 'researcher',
  role: 'executor',
  name: '调研专家',
  description: '多步拆解 + 逐项执行，适合深度调研、长文档产出、系统性分析',
  loopKind: PAE_LOOP_KIND,
  maxSteps: 100,
  buildPrompt: buildSystemPrompt,
  skillSources: researcherSkillSources,
}

export * from './prompts/index.ts'
