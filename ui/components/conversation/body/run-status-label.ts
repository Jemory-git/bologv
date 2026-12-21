/**
 * 运行态 → 界面文案。
 *
 * 只在这里出现一次：TurnStatus（尚无助手事件时）与 ProcessBlock（过程块内）都读它，
 * 否则两处描述必然漂移。工具只上报动作类型，中文措辞属于 UI，不该散落进各工具。
 *
 * 进度同理：量化文本由工具按自己的量纲算好（字节 / 时长 / 帧数），这里不解析单位；
 * ratio 仅作为没有文本时的百分比兜底，进度条这类图形化展示才直接消费 ratio。
 */

import type { RunStatus, RunToolStatus } from '@pkg/loop'
import type { ToolActivity, ToolProgress } from '@pkg/tools/types.ts'

const ACTIVITY_LABELS: Record<ToolActivity, string> = {
  read: '正在读取文件',
  write: '正在写入文件',
  download: '正在下载',
  unzip: '正在解压',
  exec: '正在执行命令',
  render: '正在渲染',
  generate: '正在生成',
  dispatch: '正在委托执行器',
}

/** 无快照时的兜底文案：刷新后到首条快照之间的空窗期。 */
export const RUN_STATUS_FALLBACK = '正在处理'

/** 运行态文案；phase 为 idle 或快照缺失时返回 undefined（调用方决定兜底）。 */
export function runStatusLabel(status: RunStatus | undefined): string | undefined {
  if (status === undefined || status.phase === 'idle') return undefined

  // plan 只有 PAE 循环会填：规划/执行项/汇总三段优先于通用的「正在思考」。
  // 工具阶段标题让位给工具动作，避免一行里挤两个长短语。
  const plan = planStatusText(status.plan, status.phase === 'thinking')
  if (status.phase === 'thinking') return plan ?? '正在思考'

  // 并行执行时可能有多个在跑工具，逐个渲染后用「 · 」连接；顺序即调用顺序。
  const toolTexts = status.tools.map(toolStatusText)
  return [plan, ...toolTexts].filter(isText).join(' · ') || undefined
}

/** PAE 阶段文案；withTitle 只在思考阶段为真，执行中统一用「第几项」定位。 */
function planStatusText(plan: RunStatus['plan'], withTitle: boolean): string | undefined {
  if (plan === undefined) return undefined

  switch (plan.phase) {
    case 'planning':
      return '正在制定计划'
    case 'executing': {
      const index = plan.currentIndex ?? plan.doneCount + 1
      const position = `第 ${index}/${plan.totalCount} 项`
      return withTitle && isText(plan.currentTitle) ? `${position}：${plan.currentTitle}` : position
    }
    case 'summarizing':
      return '正在汇总结果'
  }
}

/** 工具动作文案：动作类型 + 工具自报细节 + 量化进度。 */
function toolStatusText(tool: RunToolStatus): string {
  // 挂起待审批不是「正在执行」：明示等待用户裁决，避免用户以为卡住了。
  if (tool.awaiting === true) return `等待审批：${tool.uiName}`
  const action = tool.activity === undefined ? `正在调用 ${tool.uiName}` : ACTIVITY_LABELS[tool.activity]
  return [action, tool.detail, progressText(tool.progress)].filter(isText).join(' · ')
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
