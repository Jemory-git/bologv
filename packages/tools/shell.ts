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
 * 解码命令输出：先按 UTF-8 严格解码，失败则按 GBK 解码。
 *
 * Windows 控制台命令按本地代码页输出（中文系统为 GBK），而跨平台工具（git、python）通常输出 UTF-8；
 * 预设任一种都会让另一类变成乱码。严格 UTF-8 失败即回退，覆盖两种现实。
 * 必须整段解码：逐 chunk 解码会在多字节字符被 chunk 边界劈开时产生乱码。
 */
export function decodeOutput(buffer: Buffer): string {
  if (buffer.length === 0) return ''
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      return new TextDecoder('gbk').decode(buffer)
    } catch {
      return buffer.toString('utf-8')
    }
  }
}
