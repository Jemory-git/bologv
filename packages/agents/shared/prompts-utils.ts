/**
 * prompt 构建共享工具：从各 agent 的 prompts/index.ts 抽离而来。
 *
 * 内容：
 *   - interpolate：{{marker}} 统一插值 + 未知 marker 抛错（避免静默漏填）
 *   - renderSections：多段 .md 插值后用 \n\n 拼接
 *   - renderToolCatalog：按「本轮可直接调用 / 需先激活」分组渲染
 *   - renderSkillCatalog：skill 目录只列名字 + 一句话描述，正文由 load_skill 展开
 *
 * 共享给所有 agent 的 prompts/index.ts 使用。每个 agent 自己拼 static / dynamic，
 * 但工具目录、skill 目录、marker 插值规则统一在这里，避免每个 agent 各写一份。
 */

import { QUERY_CAPABILITIES_TOOL_NAME } from '@pkg/tools'
import type { Callable } from '@pkg/loop'
import type { SkillMeta } from '@pkg/skills'
import type { SystemPromptInput } from '../types.ts'

/** 把 {{marker}} 替换为对应值；未知 marker 抛错，避免静默漏填。 */
export function interpolate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const value = values[key]
    if (value === undefined) throw new Error(`unknown system prompt marker: ${key}`)
    return value
  })
}

/** 多段 .md 依次插值后，用 \n\n 拼成一个字符串。 */
export function renderSections(sections: readonly string[], values: Record<string, string>): string {
  return sections.map((section) => interpolate(section, values)).join('\n\n')
}

/**
 * 工具目录：按「本轮可直接调用」「需先激活」分组渲染，每组只列名称 + 描述。
 *
 * 分组标题（###）由本函数输出，父标题「## 工具目录」在 tool-catalog.md 模板里；
 * 分组就是模型要遵守的可调用边界，让它不必再靠记忆去对齐 tools 参数；
 * 第二组为空时不输出该组标题。所有 agent 共用，因为「query_capabilities 分组下发」是共享机制。
 *
 * callable 为空 = 本次请求没有下发任何工具（query_capabilities 是 fixedFavorite，
 * 工具可用时必定在 callable 里）。此时再说「需先激活」会与 tool_choice:'none' 自相矛盾，
 * 降级为只读的能力参考。
 */
export function renderToolCatalog(input: SystemPromptInput): string {
  const callableNames = new Set(input.callable.map((item) => item.name))
  // 本轮可直接调用 = callable（工具 + 编排动作）原样；动作不在工具目录里，必须由 callable 带入。
  const ready = input.callable
  const pending = input.catalog.filter((tool) => !callableNames.has(tool.name))

  if (ready.length === 0) {
    return pending.length === 0
      ? '本次请求不提供任何工具。'
      : `本次请求不提供任何工具，也无法激活工具。以下目录仅作能力参考，不要尝试调用：\n${renderToolLines(pending)}`
  }

  const sections = [`### 本轮可直接调用\n${renderToolLines(ready)}`]
  if (pending.length > 0) {
    sections.push(`### 需先激活（先调用 ${QUERY_CAPABILITIES_TOOL_NAME}）\n${renderToolLines(pending)}`)
  }
  return sections.join('\n\n')
}

function renderToolLines(items: readonly Callable[]): string {
  return items.map((item) => `- ${item.name}：${item.description}`).join('\n')
}

/**
 * skill 目录：只列名字 + 一句话描述，正文由 load_skill 按需展开。
 * 列在这里的名字必须同时可加载，否则模型会「看得到却用不了」。
 */
export function renderSkillCatalog(skills: readonly SkillMeta[]): string {
  if (skills.length === 0) return ''
  return skills.map((skill) => `- ${skill.name}：${skill.description}`).join('\n')
}
