/**
 * 会话暂存能力工厂：构造 ToolScratchApi。
 *
 * 与 fs 沙箱的区别只在「根」：fs 根是项目目录（用户的代码），
 * scratch 根是共享暂存根下的本会话子目录（应用自己的数据）。越界规则复用 paths.ts，
 * 因此两个可写区各有明确边界，不会因为「都在磁盘上」而互相穿透。
 *
 * 根在 run 开始时随会话身份冻结，整个 run 指向同一个暂存目录。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, extname, resolve } from 'node:path'
import { killTree } from '../factory.ts'
import { resolveWithin } from '../support/paths.ts'
import { decodeOutput, findOnPath, resolveShell } from './shell.ts'
import { invocationOf, type ApprovalWaitState, type ShellResult, type ToolScratchApi } from '../types.ts'
import { createPausableTimer } from './wait.ts'
import type { SandboxService } from '@pkg/sandbox/types.ts'

/** 越界报错文案中的边界名。 */
const LABEL = '暂存目录'

/** run 默认超时（毫秒）。 */
const DEFAULT_RUN_TIMEOUT = 60_000
/** run 单路输出字符预算，超出截断，防止撑爆 context。 */
const MAX_RUN_OUTPUT = 16_000

export function buildScratchApi(scratchDir: string, sandbox?: SandboxService): ToolScratchApi {
  const root = resolve(scratchDir)

  return {
    dir: async () => root,

    async write(relPath, content) {
      const absolute = resolveWithin(root, relPath, LABEL)
      await mkdir(dirname(absolute), { recursive: true })
      await writeFile(absolute, content, 'utf-8')
      return absolute
    },

    async writeBinary(relPath, base64) {
      const absolute = resolveWithin(root, relPath, LABEL)
      await mkdir(dirname(absolute), { recursive: true })
      await writeFile(absolute, Buffer.from(base64, 'base64'))
      return absolute
    },

    async read(relPath) {
      return readFile(resolveWithin(root, relPath, LABEL), 'utf-8')
    },

    async list() {
      const entries = await readdir(root, { withFileTypes: true })
      return entries.map((entry) => ({ name: entry.name, isDir: entry.isDirectory() }))
    },

    async run(relPath, args = [], options = {}) {
      options.execution?.signal?.throwIfAborted()
      const absolute = resolveWithin(root, relPath, LABEL)
      const timeoutMs = options?.timeoutMs ?? DEFAULT_RUN_TIMEOUT
      // 暂存目录同时是 cwd 与 BLG_SCRATCH_DIR：与 shell_exec 同一语义，脚本内可直接取该变量
      // 定位中间产物，不必自己猜路径。
      const env: Record<string, string> = { BLG_SCRATCH_DIR: root }

      // .py 走 PATH 的 python；JS 系默认用 Electron 内置 Node（ELECTRON_RUN_AS_NODE），零外部依赖。
      // Windows 沙箱档例外：安装目录在沙箱账户下不可执行（阶段0结论），改用 PATH 上的 node；
      // 找不到则回退内置 Node，由沙箱拒绝并报错，不静默绕过。
      // 过渡态同样按「将走沙箱」选择可执行文件；最终是否真的包裹由 wrapArgv
      // 等队列落定后的返回值决定（已是 degraded 时返回 null 直跑）。
      const sandboxIntent = sandbox !== undefined
        && sandbox.status().mode !== 'off'
        && sandbox.status().level !== 'degraded'
      const isPy = extname(absolute).toLowerCase() === '.py'
      let command: string
      if (isPy) {
        command = 'python'
        // 强制 UTF-8 stdio：中文 Windows 下 python 默认按 GBK 输出，与 decodeOutput 的首选编码不一致。
        env.PYTHONUTF8 = '1'
        env.PYTHONIOENCODING = 'utf-8'
      } else if (sandboxIntent && process.platform === 'win32') {
        command = findOnPath('node') ?? process.execPath
        env.ELECTRON_RUN_AS_NODE = '1'
      } else {
        command = process.execPath
        env.ELECTRON_RUN_AS_NODE = '1'
      }

      let commandId: string | undefined
      try {
        // 沙箱包裹：argv 逐 token 引号化后经内壳执行；off/降级档直跑（独立 argv，免疫引号问题）。
        const wrapped = await sandbox?.wrapArgv([command, absolute, ...args], {
          cwd: root,
          binShell: resolveShell().path,
          env,
          signal: options.execution?.signal,
          invocation: invocationOf(options.execution),
        })
        commandId = wrapped?.commandId
        const argv = wrapped === null || wrapped === undefined ? [command, absolute, ...args] : wrapped.argv
        const spawnEnv = wrapped?.env ?? { ...process.env, ...env }
        return await spawnCollect(argv, spawnEnv, root, timeoutMs, options.execution?.signal, options.execution?.approvalWait)
      } finally {
        sandbox?.cleanupAfterCommand(commandId)
      }
    },
  }
}

// —— 进程执行 ——

/**
 * 启动子进程并收集输出；超时杀进程树（退出码 124），启动失败归入 stderr（退出码 1）；
 * 取消信号触发即杀树并抛 AbortError（execute_code 侧按用户取消收尾）。
 * 树终止后管道被逃逸孙进程持有时 close 不来，兜底定时器保证结算。
 */
function spawnCollect(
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
    // 先攒 Buffer、结束后整段解码：逐 chunk 按 UTF-8 解码会把被 chunk 边界劈开的多字节字符解坏。
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let settled = false
    let fallback: NodeJS.Timeout | undefined

    // 审批挂起期间暂停超时计时：只累计脚本实际运行的有效时间。
    const timer = createPausableTimer(timeoutMs, () => {
      stderr.push(Buffer.from(`\n执行超时（${timeoutMs}ms），已终止`))
      killTree(child)
      fallback = setTimeout(() => finish(124), 5_000)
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
    // 包裹阶段用户已停止：abort 事件先于监听注册，补查一次。
    if (signal?.aborted === true) onAbort()

    function finish(exitCode: number): void {
      if (settled) return
      settled = true
      detach()
      resolvePromise({
        stdout: truncate(decodeOutput(Buffer.concat(stdout))),
        stderr: truncate(decodeOutput(Buffer.concat(stderr))),
        exitCode,
      })
    }

    child.stdout?.on('data', (chunk: Buffer) => { stdout.push(chunk) })
    child.stderr?.on('data', (chunk: Buffer) => { stderr.push(chunk) })
    child.on('error', (error) => { stderr.push(Buffer.from(`\n${error.message}`)); finish(1) })
    child.on('close', (code) => finish(code ?? 0))
  })
}

function truncate(text: string): string {
  return text.length > MAX_RUN_OUTPUT ? `${text.slice(0, MAX_RUN_OUTPUT)}\n…（输出过长已截断）` : text
}
