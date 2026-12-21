/**
 * 风险分类器：纯函数，从工具名与参数静态识别语义危险操作。
 *
 * 窄审批的「危险」词汇：删除、下载执行、git 硬重置/清理、格式化/写盘、关机重启、注册表删除。
 * 宁可多审不可漏审——execute_code 能在受限 realm 内组合任意工具（含 shell_exec），
 * 顶层 gate 看不到内部调用，因此入口一律送审；用户可用「本会话总是允许」减少后续打扰。
 *
 * 返回 null 表示非危险（零打扰直通）；返回中文风险短语表示危险（审批卡展示）。
 * 静态匹配接受少量误报（如命令文本里恰好出现危险词）：误报的代价是一次点击，漏报的代价是不可逆操作。
 */

/** shell_exec 命令的危险模式：[正则, 风险短语]。按语义分组，命中即返回第一条。 */
const SHELL_PATTERNS: readonly (readonly [RegExp, string])[] = [
  // 下载管道到解释器：curl/wget | sh，iwr | iex（PowerShell 下载执行）。
  [/\b(?:curl|wget|invoke-webrequest|iwr)\b[^|]*\|\s*(?:ba|z|da)?sh\b/i, '下载并执行远程脚本'],
  [/\b(?:invoke-webrequest|iwr)\b[^|]*\|\s*(?:iex|invoke-expression)\b/i, '下载并执行远程脚本'],
  [/\b(?:iex|invoke-expression)\b/i, '执行动态表达式'],
  // 删除类：POSIX rm/rmdir、cmd del/erase/rd、PowerShell Remove-Item。
  [/\b(?:rm|rmdir|del|erase|rd|remove-item)\b/i, '删除文件或目录'],
  // git 不可逆操作：硬重置丢弃未提交修改；clean 删除未跟踪文件。
  [/\bgit\s+reset\s+--hard\b/i, 'git 硬重置（丢弃未提交的修改）'],
  [/\bgit\s+clean\s+(?:-\w*f\w*|--force)\b/i, 'git 清理（删除未跟踪文件）'],
  // 格式化 / 直写磁盘设备。format 只匹配盘符参数，避免误报 npm run format / git format-patch。
  [/\bformat\s+[a-z]:/i, '格式化磁盘'],
  [/\bmkfs(?:\.\w+)?\b/i, '格式化磁盘'],
  [/\bdd\b[^|]*\bof=\/dev\//i, '直接写入磁盘设备'],
  // 关机 / 重启。
  [/\b(?:shutdown|restart-computer|stop-computer)\b/i, '关机或重启'],
  // 注册表删除。
  [/\breg\s+delete\b/i, '删除注册表项'],
]

/**
 * 分类一次工具调用的风险。
 * 只认识 shell_exec 与 execute_code；其余工具（read/write/edit 等）已有自身保护，非本分类器职责。
 */
export function classifyRisk(name: string, args: Record<string, unknown>): string | null {
  if (name === 'execute_code') return '执行任意代码（可组合调用任意工具）'
  if (name !== 'shell_exec') return null
  const command = typeof args.command === 'string' ? args.command : ''
  if (command.trim() === '') return null
  for (const [pattern, risk] of SHELL_PATTERNS) {
    if (pattern.test(command)) return risk
  }
  return null
}