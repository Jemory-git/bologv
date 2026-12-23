/**
 * Shell 语义：固定执行命令时使用的 shell，并解码它的输出。
 *
 * 背景：cmd 与 Git Bash 的同名命令（find / sort / pwd）语义不同，模型在 cmd 里
 * 看到 `/c/...` 风格的 pwd 输出会误判自己在 bash 里，写出 `cd /c/...` 这类必然失败的命令。
 * 因此 Windows 上主动优先选择 bash（Git Bash）或 PowerShell，让 shell 语义与模型的
 * Unix 预期一致；都没有时才回退 cmd。
 *
 * Windows PowerShell 5.x 不支持 &&，但可用 `cmd1; if ($?) { cmd2 }` 等价替代，
 * 经 shellNotes() 注入提示后启用，排在 pwsh 之后、cmd 之前。
 *
 * 解析结果进程内缓存：shell 的安装情况在一次运行中不会变，不必每次执行都探测。
 */

import { existsSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'

export type ShellKind = 'bash' | 'powershell' | 'powershell5' | 'cmd' | 'posix'

export interface ShellInfo {
  /** shell 可执行文件路径，直接喂给 child_process 的 shell 选项。 */
  path: string
  /** shell 类别，供 prompt 告知模型该用哪套命令语法。 */
  kind: ShellKind
  /** 展示用名称（如 "Git Bash" / "PowerShell" / "cmd"）。 */
  label: string
}

/** Git Bash 的标准安装路径（兜底；Git 装非标准路径时靠 git.exe 推导）。 */
const GIT_BASH_CANDIDATES = [
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
]

/** 在 PATH 里找可执行文件；Windows 自动补 .exe。 */
export function findOnPath(baseName: string): string | null {
  const name = process.platform === 'win32' ? `${baseName}.exe` : baseName
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir.trim() === '') continue
    const candidate = join(dir, name)
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** 定位 Git Bash：PATH 里的 bash → 从 git.exe 位置推导（Git 可能装非标准路径）→ 标准路径兜底。 */
function findGitBash(): string | null {
  const onPath = findOnPath('bash')
  if (onPath !== null) return onPath

  // git.exe 通常在 <GitRoot>/cmd/git.exe，bash 在同级的 bin/ 或 usr/bin/ 下。
  const gitPath = findOnPath('git')
  if (gitPath !== null) {
    const gitRoot = resolve(gitPath, '..', '..')
    for (const sub of ['bin', join('usr', 'bin')]) {
      const candidate = join(gitRoot, sub, 'bash.exe')
      if (existsSync(candidate)) return candidate
    }
  }

  for (const candidate of GIT_BASH_CANDIDATES) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function detect(): ShellInfo {
  // macOS / Linux：/bin/sh 本身就是 POSIX shell，语义统一，无需替换。
  if (process.platform !== 'win32') {
    return { path: process.env.SHELL ?? '/bin/sh', kind: 'posix', label: 'POSIX shell' }
  }

  // Windows：bash（Git Bash）> PowerShell 7+（pwsh）> Windows PowerShell 5.x > cmd。
  // 5.x 不支持 &&，经 shellNotes() 注入 `if ($?)` 替代写法后启用，仍优于 cmd 语义。
  const bash = findGitBash()
  if (bash !== null) return { path: bash, kind: 'bash', label: 'Git Bash' }

  const pwsh = findOnPath('pwsh')
  if (pwsh !== null) return { path: pwsh, kind: 'powershell', label: 'PowerShell' }

  const ps5 = findOnPath('powershell')
  if (ps5 !== null) return { path: ps5, kind: 'powershell5', label: 'Windows PowerShell 5.x' }

  return { path: process.env.ComSpec ?? 'cmd.exe', kind: 'cmd', label: 'cmd' }
}

let cached: ShellInfo | null = null

/**
 * 沙箱档覆盖：Windows 沙箱生效时内壳固定 Windows PowerShell 5.x（MSYS bash 在
 * write-restricted token 下崩溃，阶段0实测；PowerShell 在 System32 对沙箱账户可执行）；
 * null 恢复自动探测。prompts 的 shell 标签经 resolveShell().label 自动同步，无需逐处改动。
 */
let override: ShellInfo | null = null

export function setShellOverride(info: ShellInfo | null): void {
  override = info
}

/** 解析当前环境使用的 shell；沙箱覆盖优先，否则进程内缓存探测结果。 */
export function resolveShell(): ShellInfo {
  if (override !== null) return override
  cached ??= detect()
  return cached
}

/** 当前 shell 需要额外告知模型的语法约束；无则返回空串（prompt 注入用）。 */
export function shellNotes(): string {
  const notes: string[] = []
  if (resolveShell().kind === 'powershell5') {
    notes.push(
      '- 当前 shell 为 Windows PowerShell 5.x，不支持 `&&` / `||`。条件执行用 `命令1; if ($?) { 命令2 }`（$? 表示上一条命令是否成功）；链式依次写 `命令1; if ($?) { 命令2 }; if ($?) { 命令3 }`（if 语句会传播 $?）。',
      '- PowerShell 中 `curl` / `wget` 是 Invoke-WebRequest 的别名，调用原生程序须写 `curl.exe`。',
      '- 陷阱：原生程序的 stderr 经 `2>&1` 重定向会把 $? 翻成失败，且命令的最终退出码也会变成 1（即使原生程序退出码为 0）。判断原生程序成败用 `$LASTEXITCODE -eq 0`，或避免 `2>&1` 与 $? 混用。',
    )
  }
  // 沙箱激活时 override 非空（仅 win32 会设）：受限令牌下 Schannel 握手必败，
  // 明示替代路径，防模型把 exit 35 误判为网络故障或尝试 --noproxy 绕过。
  if (override !== null && process.platform === 'win32') {
    notes.push(
      '- 沙箱已激活：Windows 受限令牌下系统 curl（Schannel）与 PowerShell 的 Invoke-WebRequest/Invoke-RestMethod 无法完成 HTTPS 握手（curl.exe 报 exit 35，即使代理已放行）。这是沙箱固有限制，不是网络故障；不要用 --noproxy 等方式绕过（出网受系统级围栏强制）。取网页内容用 web_fetch 工具；shell 内下载/请求 HTTPS 改用 Node（https/fetch）或 Python（urllib/requests），它们走代理可正常出网；白名单外域名会弹审批卡。',
    )
  }
  return notes.join('\n')
}

/**
 * 解码命令输出：按行判断编码。
 *
 * Windows 上同一条命令的输出可能混着两种编码：git bash 的 ls 按 UTF-8 输出，python 与部分
 * 控制台工具按本地代码页（中文为 GBK）输出。整段编码只能二选一——只要出现一段非 UTF-8，
 * 整段就会回退 GBK，把合法的 UTF-8 中文一起解成乱码。
 * 按 0x0A 切行是字节安全的：UTF-8 的续字节（≥0x80）与 GBK 的尾字节（≥0x40）都不会是 0x0A，
 * 切点不会落在多字节字符中间。
 */
export function decodeOutput(buffer: Buffer): string {
  if (buffer.length === 0) return ''

  const lines: string[] = []
  let start = 0
  for (;;) {
    const end = buffer.indexOf(0x0a, start)
    const lineEnd = end === -1 ? buffer.length : end
    lines.push(decodeLine(buffer.subarray(start, lineEnd)))
    if (end === -1) return lines.join('\n')
    start = end + 1
  }
}

/** 单行解码：优先严格 UTF-8，失败按 GBK。 */
function decodeLine(line: Buffer): string {
  if (line.length === 0) return ''
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(line)
  } catch {
    return new TextDecoder('gbk').decode(line)
  }
}
