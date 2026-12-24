/**
 * Tool 运行时能力工厂：构造 ToolFsApi / ToolShellApi。
 *
 * 所有能力都有沙箱/安全约束：
 *   - fs：只允许读写 rootDir 之内，超出路径直接报错
 *   - shell：以 rootDir 为工作目录执行，默认 30s 超时，输出截断 20KB；
 *     沙箱生效时经 SandboxService 包裹为受限进程（fail-closed：包裹失败抛错，不静默直跑），
 *     off/降级档直跑；BLG_SCRATCH_DIR 告知会话暂存目录
 */

import { resolve } from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { readFile, realpath, stat, writeFile, mkdir, readdir } from 'node:fs/promises'
import { isInside, resolveWithin } from './support/paths.ts'
import { decodeOutput, resolveShell } from './capabilities/shell.ts'
import { invocationOf, type ApprovalWaitState, type ShellResult, type ToolFsApi, type ToolShellApi } from './types.ts'
import { createPausableTimer } from './capabilities/wait.ts'
import type { ShellKind } from './capabilities/shell.ts'
import type { SandboxService } from '@pkg/sandbox/types.ts'

const MAX_FILE_BYTES = 2 * 1024 * 1024     // 2MB
const MAX_SHELL_CAPTURE = 4 * 1024 * 1024  // maxBuffer：兜住意外的大输出，超过即终止子进程
const MAX_SHELL_HEAD = 12 * 1024           // 回灌时保留的头部长度（命令回显、开头结论）
const MAX_SHELL_TAIL = 8 * 1024            // 回灌时保留的尾部长度（错误摘要、统计行）
const MAX_SHELL_OUTPUT = MAX_SHELL_HEAD + MAX_SHELL_TAIL
const DEFAULT_SHELL_TIMEOUT = 30_000

// —— 路径安全检查 ——

/** 沙箱标签，用于越界报错文案。 */
const SANDBOX_LABEL = '沙箱'

async function verifyRealPath(rootDir: string, absolute: string): Promise<void> {
  // 解析符号链接后再校验一次，防止链接把读取带出沙箱。
  const realRoot = await realpath(rootDir)
  const realTarget = await realpath(absolute)
  if (!isInside(realRoot, realTarget)) throw new Error('路径经符号链接解析后超出沙箱范围')
}

// —— FS API ——

/**
 * 构造沙箱 fs：根在 run 开始时随会话身份一并冻结，因此这里持常量，
 * 所有相对路径解析到同一个根，rootDir 也可被工具同步读取。
 */
export function buildFsApi(rootDir: string): ToolFsApi {
  const root = resolve(rootDir)

  return {
    rootDir: root,

    async readText(relPath) {
      const absolute = resolveWithin(root, relPath, SANDBOX_LABEL)
      await verifyRealPath(root, absolute)
      const info = await stat(absolute)
      if (info.size > MAX_FILE_BYTES) {
        throw new Error(`文件过大：${info.size} 字节（上限 ${MAX_FILE_BYTES} 字节）`)
      }
      // 不做字符截断：截断属于「给模型看什么」，由各工具按自己的行数/字数预算处理；
      // 能力层截断会悄悄破坏 grep 与 edit 的完整性。
      return readFile(absolute, 'utf-8')
    },

    async readAsBase64(relPath) {
      const absolute = resolveWithin(root, relPath, SANDBOX_LABEL)
      await verifyRealPath(root, absolute)
      const info = await stat(absolute)
      if (info.size > MAX_FILE_BYTES) {
        throw new Error(`文件过大：${info.size} 字节（上限 ${MAX_FILE_BYTES} 字节）`)
      }
      const buf = await readFile(absolute)
      const mime = guessMime(absolute)
      return { mime, data: buf.toString('base64') }
    },

    async writeText(relPath, content) {
      const absolute = resolveWithin(root, relPath, SANDBOX_LABEL)
      const parent = resolve(absolute, '..')
      await mkdir(parent, { recursive: true })
      await writeFile(absolute, content, 'utf-8')
    },

    async writeBinary(relPath, base64) {
      const absolute = resolveWithin(root, relPath, SANDBOX_LABEL)
      const parent = resolve(absolute, '..')
      await mkdir(parent, { recursive: true })
      // base64 入参（不带 data URL 前缀）；非合法 base64 交给 Buffer 抛错，不静默吞掉。
      await writeFile(absolute, Buffer.from(base64, 'base64'))
    },

    async listDir(relPath) {
      // 空串表示根目录：walkFiles 从 '' 起遍历，必须能列出根，否则整个扫描静默返回空。
      // 不交给 resolveSafe——它对空串抛「路径必须是非空字符串」，那是针对读具体文件的约束。
      const absolute = relPath.trim() === '' ? root : resolveWithin(root, relPath, SANDBOX_LABEL)
      await verifyRealPath(root, absolute)
      const entries = await readdir(absolute, { withFileTypes: true })
      return entries.map((e) => ({ name: e.name, isDir: e.isDirectory() }))
    },

    async stat(relPath) {
      const absolute = resolveWithin(root, relPath, SANDBOX_LABEL)
      await verifyRealPath(root, absolute)
      const info = await stat(absolute)
      return { size: info.size, isDir: info.isDirectory(), modified: info.mtimeMs }
    },
  }
}

function guessMime(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    pdf: 'application/pdf',
  }
  return map[ext] ?? 'application/octet-stream'
}

// —— Shell API ——

/** shell 类别 → 解释整条命令的旗标（sandbox 包裹时由 srt 内部处理，直跑时显式拼接）。 */
function shellFlags(kind: ShellKind): string[] {
  switch (kind) {
    case 'bash':
    case 'posix':
      return ['-c']
    case 'cmd':
      return ['/d', '/s', '/c']
    case 'powershell':
    case 'powershell5':
      return ['-NoProfile', '-Command']
  }
}

/**
 * 构造 shell 能力：cwd 与暂存目录都在 run 开始时随会话身份冻结。
 * 沙箱生效时命令经 SandboxService 包裹为受限进程；off/降级档直跑（行为同改造前）。
 */
export function buildShellApi(cwd: string, scratchDir: string, sandbox?: SandboxService): ToolShellApi {
  return {
    async exec(command, options = {}) {
      options.execution?.signal?.throwIfAborted()
      const timeout = options.timeoutMs ?? DEFAULT_SHELL_TIMEOUT
      const shell = resolveShell()
      let commandId: string | undefined

      try {
        // 沙箱包裹：level=sandbox 时失败抛错（fail-closed），绝不静默直跑。
        const wrapped = await sandbox?.wrapCommand(command, {
          cwd,
          binShell: shell.path,
          env: { BLG_SCRATCH_DIR: scratchDir },
          signal: options.execution?.signal,
          invocation: invocationOf(options.execution),
        })
        commandId = wrapped?.commandId
        // cwd 与 fs 沙箱同根；命令整体交给内壳解释，管道、重定向与带引号参数由内壳解析。
        const argv = wrapped === null || wrapped === undefined
          ? [shell.path, ...shellFlags(shell.kind), command]
          : wrapped.argv
        const env = wrapped?.env ?? { ...process.env, BLG_SCRATCH_DIR: scratchDir }

        return await runShell(argv, env, cwd, timeout, options.execution?.signal, options.execution?.approvalWait)
      } finally {
        sandbox?.cleanupAfterCommand(commandId)
      }
    },
  }
}

/**
 * 终止整棵子进程树：child.kill() 只杀直接子进程，Windows 上孙进程继承 stdio
 * 管道句柄会让 close 永不触发（promise 挂死）、命令继续跑。
 * Windows 用 taskkill /T /F 按 pid 杀树；POSIX 以独立进程组 spawn、按组负 pid 杀。
 * 树终止失败退回 kill 直接子进程（best-effort，上层另有兜底结算）。
 */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    child.kill()
    return
  }
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    killer.on('error', () => child.kill())
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill()
    }
  }
}

/**
 * 统一 spawn 通道（shell:false）：自管每流捕获上限与超时，错误语义与旧 execFile 版一致——
 * 启动失败抛错（工具能力失败，模型须换做法）；超限/超时/非零退出连同已捕获输出回灌。
 * 取消信号触发即杀进程树并抛 AbortError（循环按 run/aborted 收尾，不记失败结果）。
 * 输出先攒 Buffer、结束后整段解码（decodeOutput），不预设 UTF-8。
 */
function runShell(
  argv: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
  approvalWait?: ApprovalWaitState,
): Promise<ShellResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    // POSIX 独立进程组：killTree 按组杀，孙进程不漏网。
    const child: ChildProcess = spawn(argv[0] ?? '', argv.slice(1), {
      cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32',
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let overflow = false
    let timedOut = false
    let settled = false

    // 兜底结算：树终止后管道仍被逃逸孙进程持有时 close 不来，不能让 promise 挂死。
    let fallback: NodeJS.Timeout | undefined
    const armFallback = (): void => {
      fallback = setTimeout(() => finish(timedOut ? 124 : -1), 5_000)
    }

    // 审批挂起期间暂停命令超时计时：只累计命令实际运行的有效时间。
    const timer = createPausableTimer(timeoutMs, () => {
      timedOut = true
      killTree(child)
      armFallback()
    })
    const unsubscribeWait = approvalWait?.subscribe((waiting) => {
      if (waiting) timer.pause()
      else timer.resume()
    }) ?? (() => {})

    const detach = (): void => {
      timer.stop()
      unsubscribeWait()
      if (fallback !== undefined) clearTimeout(fallback)
      signal?.removeEventListener('abort', onAbort)
    }

    function onAbort(): void {
      if (settled) return
      settled = true
      detach()
      killTree(child)
      rejectPromise(signal?.reason ?? new DOMException('aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    // 包裹阶段（wrapCommand await）用户已停止：abort 事件先于监听注册，补查一次。
    if (signal?.aborted === true) onAbort()

    function finish(exitCode: number): void {
      if (settled) return
      settled = true
      detach()
      let errText = decodeOutput(Buffer.concat(stderr))
      // 输出超限：命令跑起来了、只是输出过大被终止，已捕获部分仍有效；截断回灌并给收窄建议。
      if (overflow) {
        const notice =
          `输出超过上限（${MAX_SHELL_CAPTURE / 1024 / 1024}MB）被终止，` +
          `仅保留首尾共 ${MAX_SHELL_OUTPUT / 1024}KB，请缩小输出范围（如限定路径、加 | head）后重试`
        errText = [notice, errText].filter(Boolean).join('\n')
      }
      if (timedOut) errText = `命令超时（${timeoutMs}ms）被终止`
      resolvePromise({
        stdout: truncate(decodeOutput(Buffer.concat(stdout))),
        stderr: truncate(errText),
        exitCode,
      })
    }

    function capture(stream: Buffer[], chunk: Buffer, bytes: number): number {
      const total = bytes + chunk.length
      if (!overflow && total > MAX_SHELL_CAPTURE) {
        overflow = true
        killTree(child)
        armFallback()
      }
      stream.push(chunk)
      return total
    }

    child.stdout?.on('data', (chunk: Buffer) => { stdoutBytes = capture(stdout, chunk, stdoutBytes) })
    child.stderr?.on('data', (chunk: Buffer) => { stderrBytes = capture(stderr, chunk, stderrBytes) })
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      detach()
      // 进程根本没起来（命令不存在、无执行权限）：工具能力失败，抛错而非伪装成退出码。
      rejectPromise(new Error(`命令无法启动（${error.code ?? 'UNKNOWN'}）：${error.message}`))
    })
    child.on('close', (code) => finish(code ?? -1))
  })
}

/**
 * 截断单流输出：保留头部（命令回显、开头结论）与尾部（错误摘要、统计行），中间标注省略量。
 * 只留头部会丢掉命令输出里最关键的结尾——例如查找结果的计数、失败原因往往在最后几行。
 */
function truncate(text: string): string {
  if (text.length <= MAX_SHELL_OUTPUT) return text

  // 按行边界切分，避免把一行劈成两半；单行超长输出（无换行）时退回按字符切。
  const headNewline = text.lastIndexOf('\n', MAX_SHELL_HEAD)
  const tailNewline = text.indexOf('\n', text.length - MAX_SHELL_TAIL)
  const headEnd = headNewline === -1 ? MAX_SHELL_HEAD : headNewline + 1
  const tailStart = tailNewline === -1 ? text.length - MAX_SHELL_TAIL : tailNewline + 1

  const omitted = text.slice(headEnd, tailStart)
  const omittedLines = omitted.split('\n').length - 1
  return `${text.slice(0, headEnd)}…（省略 ${omittedLines} 行 / ${omitted.length} 字符）…\n${text.slice(tailStart)}`
}
