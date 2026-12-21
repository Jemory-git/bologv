import identity from './identity.md'
import behavior from './behavior.md'

import { constitution, environment, renderSections, renderSkillCatalog, renderToolCatalog, rules, skillCatalog as skillCatalogTemplate, toolCatalog as toolCatalogTemplate, toolPolicy } from '../../shared/index.ts'
import { resolveShell, shellNotes } from '@pkg/tools'

import type { SystemPromptInput, SystemPromptParts } from '../../types.ts'

export type { SystemPromptInput, SystemPromptParts } from '../../types.ts'

/**
 * 设计师 prompt 构建：结构与 assistant 同构，复用全部 shared .md 与 helper。
 * static = identity（设计师身份）+ 共享宪法/规则/工具约束 + behavior（设计观 + 工作流）
 * dynamic = 共享 environment + 工具目录 + skill 目录
 */
export function buildDesignerPrompt(input: SystemPromptInput): SystemPromptParts {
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
  ]

  return {
    static: renderSections([identity, constitution, rules, toolPolicy, behavior], values),
    dynamic: renderSections(dynamicSections, values),
  }
}
