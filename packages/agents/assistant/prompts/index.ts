/**
 * 通用助手 prompt 构建：只声明本 agent 的 identity / behavior。
 *
 * 段序、marker 取值与共享 .md 的装配统一由 shared/prompt-assembly.ts 负责，
 * 这里不再各自拼 static / dynamic。
 */

import identity from './identity.md'
import behavior from './behavior.md'

import { assemblePrompt } from '../../shared/prompt-assembly.ts'

import type { SystemPromptInput, SystemPromptParts } from '../../types.ts'

export type { SystemPromptInput, SystemPromptParts } from '../../types.ts'

export function buildSystemPrompt(input: SystemPromptInput): SystemPromptParts {
  return assemblePrompt(input, { identity, behavior })
}
