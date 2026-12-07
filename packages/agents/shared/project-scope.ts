/**
 * 项目归属描述：所有 agent 共用的同一句表述。
 *
 * 默认项目只是「未选项目的会话」的托管锚点，UI 不把它当作项目展示（见 useActiveProject 的 isDefaultProject），
 * prompt 必须保持同一语义，否则模型会向用户描述一个界面上不存在的项目。
 */

import type { SystemPromptInput } from '../types.ts'

export function describeProjectScope(
  input: Pick<SystemPromptInput, 'projectName' | 'isDefaultProject'>,
): string {
  return input.isDefaultProject
    ? `当前会话未归入项目（${input.projectName}）`
    : `当前项目：${input.projectName}`
}
