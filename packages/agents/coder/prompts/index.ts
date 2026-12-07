/**
 * 编码助手 prompt：当前为最小实现，先把多 agent 的绑定链路跑通。
 *
 * 与通用助手不同：更强调直接给出可落地的代码改动；skill 目录只列名字，正文仍由 load_skill 展开。
 */

import { resolveShell } from '@pkg/tools'

import { describeProjectScope } from '../../shared/project-scope.ts'

import type { SystemPromptInput, SystemPromptParts } from '../../types.ts'

export function buildCoderPrompt(input: SystemPromptInput): SystemPromptParts {
  const skillNames = (input.skills ?? []).map((skill) => skill.name)
  const callableNames = input.callable.map((tool) => tool.name)

  // PTC 说明：如果 execute_code 可用，列出可调用的工具函数
  const ptcHint = callableNames.includes('execute_code')
    ? [
        '',
        '## execute_code 工具可用函数',
        '',
        '在 execute_code 工具的代码中，可直接调用以下 async 函数（参数为对象，返回字符串）：',
        '',
        ...input.callable
          .filter((tool) => tool.name !== 'execute_code')
          .map((tool) => `- **${tool.name}**(args): ${tool.description.split('\n')[0]}`),
        '',
        '**工具返回值**：代码里多数工具直接返回结构化结果——read_file 返回纯文本原文（无需传 raw）、find_files 返回 [{path,size}]、grep_files 返回 [{path,line,text}]，可直接用 JS 处理，无需解析带行号/后缀的文本。',
        '',
        '示例：',
        '```javascript',
        'const content = await read_file({ path: "package.json" });',
        'const pkg = JSON.parse(content);',
        'return `项目：${pkg.name}`;',
        '```',
      ].join('\n')
    : ''

  return {
    static:
      '你是编码助手，专注于读写代码、定位问题与执行命令。回答尽量给出可直接落地的改动。' +
      '\n\n对于复杂任务（需要循环、条件、组合多个工具），优先使用 execute_code 工具生成代码一次完成，而非多轮工具调用。',
    dynamic: [
      describeProjectScope(input),
      `工作目录：${input.workingDir}`,
      `Shell：${resolveShell().label}（shell_exec 的命令由此 shell 解释，请使用该 shell 的语法与命令）`,
      `本轮可直接调用：${callableNames.join('、') || '无'}`,
      `可用 skill：${skillNames.join('、') || '无'}`,
      ptcHint,
    ]
      .filter(Boolean)
      .join('\n'),
  }
}
