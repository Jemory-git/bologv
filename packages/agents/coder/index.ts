/** 编码助手：用于验证多 agent 绑定链路的最小 persona，后续可扩展为完整 prompt 体系。 */
import { RA_LOOP_KIND } from '@pkg/loop'
import type { AgentDefinition } from '../types.ts'
import { buildCoderPrompt } from './prompts/index.ts'
import { coderSkillSources } from './skills/index.ts'

export const coderAgent: AgentDefinition = {
  id: 'coder',
  name: '编码助手',
  description: '面向代码读写与命令执行的助手',
  loopKind: RA_LOOP_KIND,
  maxSteps: 12,
  buildPrompt: buildCoderPrompt,
  skillSources: coderSkillSources,
}

export * from './prompts/index.ts'
