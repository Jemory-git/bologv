import { RA_LOOP_KIND } from '@pkg/loop'
import type { AgentDefinition } from '../types.ts'
import { buildDesignerPrompt } from './prompts/index.ts'
import { designerSkillSources } from './skills/index.ts'

export const designerAgent: AgentDefinition = {
  id: 'designer',
  name: '设计师',
  description: '视觉设计助手：品牌视觉、海报、社媒配图与 UI 界面',
  loopKind: RA_LOOP_KIND,
  maxSteps: 50,
  buildPrompt: buildDesignerPrompt,
  skillSources: designerSkillSources,
}

export * from './prompts/index.ts'
