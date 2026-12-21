/**
 * researcher agent prompt 构建：
 *   - static = identity + 共享宪法/规则/工具约束 + behavior（跨请求不变，利于模型侧前缀缓存）
 *   - dynamic = shared environment + 工具目录 + skill 目录 + PAE 阶段专属指令（随请求变化）
 *
 * 与 assistant 共享绝大多数模板，唯一差异是 dynamic 里根据 input.plan?.phase 注入三段式阶段上下文。
 * researcher 是 executor，只经 dispatch 在 PAE 循环里运行；plan 缺省时阶段段跳过。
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
    ...renderPhaseSection(input),
  ]

  return {
    static: renderSections([identity, constitution, rules, toolPolicy, behavior], values),
    dynamic: renderSections(dynamicSections, values),
  }
}

/**
 * 根据 PAE 阶段注入动态指令段；没有 plan 字段时返回空数组。
 */
function renderPhaseSection(input: SystemPromptInput): string[] {
  const phase = input.plan?.phase
  if (!phase) return []

  switch (phase) {
    case 'planning':
      return [
        `## 当前阶段：规划`,
        `你正在为委托任务制定执行计划。本次请求不提供任何工具。`,
        `执行预算约 ${input.maxSteps - 2} 步（扣除规划与汇总，按项均分）。`,
        `请按「规划阶段」的要求输出 JSON 数组计划。`,
      ]
    case 'executing': {
      const goal = input.plan?.currentGoal?.trim()
      const itemStep = input.plan?.itemStep
      const itemSubBudget = input.plan?.itemSubBudget
      const lines = [
        `## 当前阶段：执行（${input.plan?.currentIndex ?? '?'}/${input.plan?.totalItems ?? '?'}）`,
        `你正在执行计划中的这一项：**${input.plan?.currentTitle ?? ''}**。`,
        ...(goal ? [`本项要达成的目标：${goal}`] : []),
        `已完成步骤的结论已作为上下文提供。`,
        `可使用工具完成本步骤目标。`,
      ]
      if (itemStep !== undefined && itemSubBudget !== undefined) {
        const isFinal = itemStep >= itemSubBudget
        lines.push(
          `本项执行预算共 ${itemSubBudget} 步，本次是第 ${itemStep} 步（含本次）。`,
          isFinal
            ? '这是本项最后一步：若目标已达成，请直接用纯文本总结收尾，不要发起工具调用——最后一步的工具调用不会被执行，且会导致本项被判失败。'
            : '目标达成后请用纯文本总结收尾；在本项最后一步发起的工具调用不会被执行，且会导致本项被判失败。',
        )
      }
      return lines
    }
    case 'summarizing':
      return [
        `## 当前阶段：汇总`,
        `所有步骤已执行完毕（或因预算/中止提前结束）。本次请求不提供任何工具。`,
        `请按「汇总阶段」的要求给出最终答复。`,
      ]
  }
}
