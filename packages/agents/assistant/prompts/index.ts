/**
 * 通用助手 prompt 构建：
 *   - static = identity + 共享宪法/规则/工具约束 + behavior（跨请求不变，利于模型侧前缀缓存）
 *   - dynamic = 共享 environment + 工具目录 + skill 目录 + 可能的收尾/领域尾段（随请求变化）
 *
 * 共享 .md 与 helper 全部从 @pkg/agents/shared 导入，避免每个 agent 复制一份。
 * identity / behavior 是 assistant 专属，留在此目录。
 */

import identity from './identity.md'
import behavior from './behavior.md'

import { constitution, environment, renderSections, renderSkillCatalog, renderToolCatalog, rules, skillCatalog as skillCatalogTemplate, toolCatalog as toolCatalogTemplate, toolPolicy } from '../../shared/index.ts'
import { resolveShell, shellNotes } from '@pkg/tools'

import type { SystemPromptInput, SystemPromptParts } from '../../types.ts'

export type { SystemPromptInput, SystemPromptParts } from '../../types.ts'

export function buildSystemPrompt(input: SystemPromptInput): SystemPromptParts {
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
