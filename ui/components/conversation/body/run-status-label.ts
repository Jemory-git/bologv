/**
 * 运行态 → 界面文案。
 *
 * 只在这里出现一次：TurnStatus（尚无助手事件时）与 ProcessBlock（过程块内）都读它，
 * 否则两处描述必然漂移。工具只上报动作类型，中文措辞属于 UI，不该散落进各工具。
 *
 * 进度同理：量化文本由工具按自己的量纲算好（字节 / 时长 / 帧数），这里不解析单位；
 * ratio 仅作为没有文本时的百分比兜底，进度条这类图形化展示才直接消费 ratio。
 */

import type { RunStatus } from '@pkg/loop'
import type { ToolActivity, ToolProgress } from '@pkg/tools/types.ts'

const ACTIVITY_LABELS: Record<ToolActivity, string> = {
  read: '正在读取文件',
  write: '正在写入文件',
  download: '正在下载',
  unzip: '正在解压',
  exec: '正在执行命令',
  render: '正在渲染',
  generate: '正在生成',
}

/** 无快照时的兜底文案：刷新后到首条快照之间的空窗期。 */
export const RUN_STATUS_FALLBACK = '正在处理'

/** 运行态文案；phase 为 idle 或快照缺失时返回 undefined（调用方决定兜底）。 */
export function runStatusLabel(status: RunStatus | undefined): string | undefined {
  if (status === undefined || status.phase === 'idle') return undefined
  if (status.phase === 'thinking') return '正在思考'

  const tool = status.tool
  if (tool === undefined) return undefined
  const action = tool.activity === undefined ? `正在调用 ${tool.uiName}` : ACTIVITY_LABELS[tool.activity]
  return [action, tool.detail, progressText(status.progress)].filter(isText).join(' · ')
}

/** 优先用工具算好的量化文本；只有 ratio 时退化为百分比；两者皆无则不显示进度。 */
function progressText(progress: ToolProgress | undefined): string | undefined {
  if (progress === undefined) return undefined
  if (isText(progress.text)) return progress.text
  return progress.ratio === undefined ? undefined : `${Math.round(progress.ratio * 100)}%`
}

function isText(value: string | undefined): value is string {
  return value !== undefined && value !== ''
}
