/** planner prompt：共享身份与行为之外，只追加当前计划的动态事实。 */

import identity from './identity.md'
import behavior from './behavior.md'

import { assemblePrompt } from '../../shared/prompt-assembly.ts'

import type { SystemPromptInput, SystemPromptParts } from '../../types.ts'

export type { SystemPromptInput, SystemPromptParts } from '../../types.ts'

export function buildSystemPrompt(input: SystemPromptInput): SystemPromptParts {
  return assemblePrompt(input, { identity, behavior, extraDynamic: renderPlanSection(input) })
}

function renderPlanSection(input: SystemPromptInput): string[] {
  const plan = input.plan
  if (plan === undefined) return []

  const lines = [
    `## 当前计划`,
    `计划 ${plan.planId}：已完成 ${plan.doneCount}/${plan.totalCount} 项。`,
  ]
  if (plan.currentItemId !== undefined) {
    lines.push(
      `当前进行中项（${plan.currentIndex ?? '?'}/${plan.totalCount}）：${plan.currentItemId}「${plan.currentTitle ?? ''}」。`,
      ...(plan.currentGoal !== undefined ? [`本项目标：${plan.currentGoal}`] : []),
    )
  } else {
    lines.push('当前没有进行中的计划项。')
  }
  return lines
}
