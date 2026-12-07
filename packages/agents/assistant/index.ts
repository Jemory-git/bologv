/** 通用助手：persona 来自 prompts/，编排用 ReAct。 */
import { RA_LOOP_KIND } from '@pkg/loop'
import type { AgentDefinition } from '../types.ts'
import { buildSystemPrompt } from './prompts/index.ts'
import { assistantSkillSources } from './skills/index.ts'

export const assistantAgent: AgentDefinition = {
  id: 'assistant',
  name: '通用助手',
  description: '默认助手：对话、文件读写与 skill 调用',
  loopKind: RA_LOOP_KIND,
  maxSteps: 20,
  buildPrompt: buildSystemPrompt,
  skillSources: assistantSkillSources,
}

export * from './prompts/index.ts'
