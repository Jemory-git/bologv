/**
 * 所有 agent 共用的 prompt 段装配：marker 取值与段序只在这里维护。
 *
 * 各 agent 只提供 identity / behavior，循环专属的额外动态段（如 PAE 阶段指令）
 * 通过 extraDynamic 追加在共享动态段之后。段序若在 agent 之间各写一份，
 * 工具目录位置与静态前缀都会漂移，前缀缓存与可调用边界随之失效。
 */

import { resolveShell, shellNotes } from '@pkg/tools'

import { renderSections, renderSkillCatalog, renderToolCatalog } from './prompts-utils.ts'
import constitution from './prompts/constitution.md'
import environment from './prompts/environment.md'
import rules from './prompts/rules.md'
import skillCatalogTemplate from './prompts/skill-catalog.md'
import toolCatalogTemplate from './prompts/tool-catalog.md'
import toolPolicy from './prompts/tool-policy.md'

import type { SystemPromptInput, SystemPromptParts } from '../types.ts'

/** agent 自有的段：身份与行为；其余共享段与顺序由本模块决定。 */
export interface PromptPartsSource {
  identity: string
  behavior: string
  /** 追加在共享动态段之后的循环专属段。 */
  extraDynamic?: readonly string[]
}

export function assemblePrompt(input: SystemPromptInput, source: PromptPartsSource): SystemPromptParts {
  const skillCatalogText = renderSkillCatalog(input.skills ?? [])

  const values: Record<string, string> = {
    platform: process.platform,
    shell: resolveShell().label,
    shellNotes: shellNotes(),
    today: new Date().toISOString().slice(0, 10),
    projectName: input.projectName,
    workingDir: input.workingDir,
    maxSteps: String(input.maxSteps),
    remainingSteps: String(input.remainingSteps),
    toolCatalog: renderToolCatalog(input),
    skillCatalog: skillCatalogText,
  }

  const dynamicSections = [
    environment,
    toolCatalogTemplate,
    ...(skillCatalogText === '' ? [] : [skillCatalogTemplate]),
    ...(source.extraDynamic ?? []),
  ]

  return {
    static: renderSections([source.identity, constitution, rules, toolPolicy, source.behavior], values),
    dynamic: renderSections(dynamicSections, values),
  }
}
