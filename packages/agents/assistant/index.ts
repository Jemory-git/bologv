/** 通用助手：persona 来自 prompts/，对话入口（ReAct 基座）。 */
import type { AgentDefinition } from '../types.ts'
import { buildSystemPrompt } from './prompts/index.ts'
import { assistantSkillSources } from './skills/index.ts'

export const assistantAgent: AgentDefinition = {
  id: 'assistant',
  role: 'conversation',
  name: '通用助手',
  description: '默认助手：对话、文件读写与 skill 调用',
  maxSteps: 50,
  buildPrompt: buildSystemPrompt,
  skillSources: assistantSkillSources,
}

export * from './prompts/index.ts'
