/**
 * shell_exec —— 执行 shell 命令。
 *
 * 工厂函数：构造时注入 ctx，run 通过闭包使用 ctx.shell。默认 30s 超时，输出截断 20KB。
 */

import type { ToolFactory } from '../types.ts'

export const shellExec: ToolFactory = (ctx) => ({
  name: 'shell_exec',
  uiName: '使用shell执行命令',
  description:
    '执行 shell 命令并返回 exit code、stdout、stderr。整条命令交给系统 shell 解释，支持管道、重定向与带引号的参数（`&&` 是否可用取决于当前 shell，见系统提示）。适合构建、运行脚本、安装依赖、运行测试等。非零 exit code 表示命令执行失败，请读 stderr 判断原因。以项目工作目录为起始目录，命令内部可 cd 或访问其他路径。临时脚本与中间产物写入会话暂存目录（环境变量 BLG_SCRATCH_DIR，PowerShell 用 $env:BLG_SCRATCH_DIR）；不要假设 /tmp 等平台路径可用，暂存目录随会话删除自动清理。文件写入/修改优先用 write_file / edit_file（先 query_capabilities 激活）；shell 仅用于无专用工具的操作，不得用 cp、重定向等规避 write_file 的激活要求与覆盖保护。',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的完整命令，如 "python --version"、"ls -la | head"' },
      timeoutMs: { type: 'integer', description: '可选。超时毫秒数（默认 30000）' },
    },
    required: ['command'],
  },
  async run(args, execution) {
    if (!ctx.shell) {
      return { ok: false, content: 'Tool 未配置 Shell 能力' }
    }
    const command = String(args.command ?? '').trim()
    if (!command) return { ok: false, content: 'command 不能为空' }

    const timeoutMs = args.timeoutMs !== undefined ? Number(args.timeoutMs) : undefined
    const result = await ctx.shell.exec(command, { timeoutMs, execution })

    const lines = [
      `exit code: ${result.exitCode}`,
    ]
    if (result.stdout) lines.push(`--- stdout ---\n${result.stdout}`)
    if (result.stderr) lines.push(`--- stderr ---\n${result.stderr}`)
    // 非零退出码是命令的执行结果，不是工具失败：调用方需要拿到 stdout/stderr 自行判断。
    return { ok: true, content: lines.join('\n') }
  },
})
