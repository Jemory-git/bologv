/**
 * 编码助手 prompt：当前为最小实现，先把多 agent 的绑定链路跑通。
 *
 * 与通用助手不同：更强调直接给出可落地的代码改动；技能目录只列名字，正文仍由 load_skill 展开。
 */

import type { SystemPromptInput, SystemPromptParts } from '../../types.ts'

export function buildCoderPrompt(input: SystemPromptInput): SystemPromptParts {
  const skillNames = (input.skills ?? []).map((skill) => skill.name)
  return {
    static: '你是编码助手，专注于读写代码、定位问题与执行命令。回答尽量给出可直接落地的改动。',
    dynamic: [
      `工作目录：${input.workingDir}`,
      `本轮可直接调用：${input.callable.map((tool) => tool.name).join('、') || '无'}`,
      `可用技能：${skillNames.join('、') || '无'}`,
    ].join('\n'),
  }
}
