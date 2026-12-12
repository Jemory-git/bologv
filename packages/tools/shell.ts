/**
 * Shell 语义：固定执行命令时使用的 shell，并解码它的输出。
 *
 * 背景：cmd 与 Git Bash 的同名命令（find / sort / pwd）语义不同，模型在 cmd 里
 * 看到 `/c/...` 风格的 pwd 输出会误判自己在 bash 里，写出 `cd /c/...` 这类必然失败的命令。
 * 因此 Windows 上主动优先选择 bash（Git Bash）或 PowerShell，让 shell 语义与模型的
 * Unix 预期一致；只有两者都没有时才回退 cmd。
 *
 * 解析结果进程内缓存：shell 的安装情况在一次运行中不会变，不必每次执行都探测。
 */

import { existsSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'

export type ShellKind = 'bash' | 'powershell' | 'cmd' | 'posix'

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
function findOnPath(baseName: string): string | null {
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

  // Windows：bash（Git Bash）> PowerShell 7+（pwsh）> cmd。
  // 刻意跳过 Windows PowerShell 5.x（powershell.exe）：它连 && 都不支持（7+ 才支持），
  // 对习惯 Unix 的模型来说比 cmd 更容易写错，不作为中间档。
  const bash = findGitBash()
  if (bash !== null) return { path: bash, kind: 'bash', label: 'Git Bash' }

  const pwsh = findOnPath('pwsh')
  if (pwsh !== null) return { path: pwsh, kind: 'powershell', label: 'PowerShell' }

  return { path: process.env.ComSpec ?? 'cmd.exe', kind: 'cmd', label: 'cmd' }
}

let cached: ShellInfo | null = null

/** 解析当前环境使用的 shell；结果进程内缓存。 */
export function resolveShell(): ShellInfo {
  cached ??= detect()
  return cached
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
