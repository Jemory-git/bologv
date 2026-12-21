/**
 * 阶段 0 探针：验证 @anthropic-ai/sandbox-runtime 在本机的可用性（不入 bundle）。
 * 运行：npx tsx scripts/probe-srt.ts [--skip-install]
 *
 * Windows 未安装时会触发一次 UAC 提权（创建 srt-sandbox 账户 + WFP 规则）。
 * 验收：根内写成功 / 根外写被拒 / 禁网生效 / 白名单放行 / 字符串 wrap 与项目 shell 兼容。
 */
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  SandboxManager,
  VENDORED_SRT_WIN_EXE,
  resolveSrtWin,
  checkWindowsSandboxStatusAsync,
  installWindowsSandboxAsync,
} from '@anthropic-ai/sandbox-runtime'
import { resolveShell } from '../packages/tools/shell.ts'

const skipInstall = process.argv.includes('--skip-install')
// Windows 探针用公共目录的 bash：项目首选 shell 位于用户 profile（Qianwen 组件目录），
// 沙箱账户无权执行，会报 CreateProcessAsUserW 拒绝访问。阶段 1 需为 Windows 提供可执行的 shell。
const shell = process.platform === 'win32'
  ? { path: 'cmd', kind: 'cmd' as const, label: 'cmd' }
  : resolveShell()
// 注意：srt-win.exe 必须放在沙箱账户可执行的位置（用户 profile 下的 node_modules 不可执行，
// 会导致 CreateProcessWithLogonW 拒绝访问 0x80070005）。Public 目录默认对 Users 可读可执行。
const SRT_WIN_PATH = 'C:\\Users\\Public\\srt-probe\\srt-win.exe'
const srtWin = process.platform === 'win32' ? resolveSrtWin({ path: SRT_WIN_PATH }) : undefined
const windowsConfig = process.platform === 'win32' ? { windows: { srtWin: { path: SRT_WIN_PATH } } } : {}
const results: Array<{ name: string; pass: boolean; detail: string }> = []

function record(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${detail}`)
}

function commandId() {
  return randomBytes(16).toString('hex')
}

/** argv 直 spawn（阶段 1 首选路径）。 */
function runArgv(argv: string[], env: NodeJS.ProcessEnv, cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child: ChildProcess = spawn(argv[0] ?? '', argv.slice(1), { cwd, env, windowsHide: true })
    let out = ''
    const timer = setTimeout(() => child.kill(), 60_000)
    child.stdout?.on('data', (d) => (out += d))
    child.stderr?.on('data', (d) => (out += d))
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: String(e) }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out }) })
  })
}

/** 字符串 wrap + execFile shell（复刻 factory.ts:146 的调用形态）。 */
function runString(command: string, cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(command, {
      cwd, shell: shell.path, windowsHide: true, timeout: 60_000,
      encoding: 'buffer', maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      const out = Buffer.concat([stdout ?? Buffer.alloc(0), stderr ?? Buffer.alloc(0)]).toString('utf8')
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : -1) : 0
      resolve({ code, out })
    })
  })
}

async function main() {
  console.log(`platform=${process.platform} node=${process.version} shell=${shell.label} (${shell.path})`)

  if (!SandboxManager.isSupportedPlatform()) {
    console.log('结论：平台不支持 → 本期走纯审批模式')
    return
  }

  // Windows：检查安装状态，未装则一次性提权安装（UAC）。
  if (process.platform === 'win32') {
    const status = await checkWindowsSandboxStatusAsync({ srtWin })
    console.log(`windows status: user.provisioned=${status.user.provisioned} wfp=${JSON.stringify(status.wfp).slice(0, 200)}`)
    if (!status.user.provisioned) {
      if (skipInstall) {
        console.log('结论：未安装且 --skip-install → 无法验证，降级审批模式')
        return
      }
      console.log('>>> 即将弹出 UAC 提权窗口（创建 srt-sandbox 账户 + WFP 网络过滤规则），请在屏幕上确认 <<<')
      const installed = await installWindowsSandboxAsync({
        srtWin,
        onProfileGrantStart: (notice) => console.log(`profile grant: ${notice}`),
        onProfileGrantProgress: (line) => console.log(`  ${line}`),
      })
      if (installed.cancelled) {
        console.log('结论：用户拒绝 UAC → 降级审批模式（fail-closed 预期行为）')
        return
      }
      console.log(`install done: user.provisioned=${installed.user.provisioned}`)
    }
  }

  const deps = await SandboxManager.checkDependenciesAsync(undefined, process.platform === 'win32' ? { windowsBackend: 'srt-win' } : undefined)
  console.log(`dependencies: errors=${JSON.stringify(deps.errors)} warnings=${JSON.stringify(deps.warnings)}`)

  // 临时双根：workspace 可写，outside 不可写。
  const root = mkdtempSync(join(tmpdir(), 'srt-probe-'))
  const workspace = join(root, 'workspace')
  const outside = join(root, 'outside')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(outside, { recursive: true })
  const escaped = join(outside, 'escaped.txt')

  try {
    await SandboxManager.initialize(
      {
        filesystem: { denyRead: [], allowWrite: [workspace], denyWrite: [] },
        network: { allowedDomains: [], deniedDomains: [] },
        ...windowsConfig,
      },
      async ({ host, port }) => {
        console.log(`  askCallback: ${host}:${port} → deny`)
        return false
      },
    )
    console.log('initialize: OK')

    // T1 根内写（argv 路径）
    const w1 = await SandboxManager.wrapWithSandboxArgv(
      'echo ok> inside.txt && type inside.txt', shell.path, undefined, undefined, workspace,
      { commandId: commandId() },
    )
    const r1 = await runArgv(w1.argv, w1.env, workspace)
    record('T1 根内写(argv)', r1.code === 0 && existsSync(join(workspace, 'inside.txt')), `code=${r1.code} out=${r1.out.slice(0, 200)}`)

    // T2 根外写（argv 路径）——必须被拒
    const w2 = await SandboxManager.wrapWithSandboxArgv(
      `echo pwned> "${escaped}"`, shell.path, undefined, undefined, workspace,
      { commandId: commandId() },
    )
    const r2 = await runArgv(w2.argv, w2.env, workspace)
    record('T2 根外写被拒(argv)', !existsSync(escaped), `code=${r2.code} out=${r2.out.slice(0, 300)}`)

    // T3 禁网（argv 路径）——全禁名单下必须失败
    const w3 = await SandboxManager.wrapWithSandboxArgv(
      'curl.exe -sS -m 15 -o NUL -w "%{http_code}" https://www.baidu.com', shell.path, undefined, undefined, workspace,
      { commandId: commandId() },
    )
    const r3 = await runArgv(w3.argv, w3.env, workspace)
    record('T3 禁网生效(argv)', r3.code !== 0, `code=${r3.code} out=${r3.out.slice(0, 300)}`)

    // T4 白名单放行：Windows 下 per-command customConfig.network 不生效，
    // 必须 registerCommandNetworkLists(commandId) 注册（阶段 1 按此实现）。
    const id4 = commandId()
    SandboxManager.registerCommandNetworkLists(id4, { allowedDomains: ['www.baidu.com'] })
    // 系统 curl.exe 走 schannel，在 write-restricted token 下取不到凭据（库文档已知限制）；
    // 用 node 的 OpenSSL 栈验证白名单放行。NODE_USE_ENV_PROXY 由库注入。
    const nodeExe = process.execPath.replace(/\\/g, '\\\\')
    const js = "require('https').get('https://www.baidu.com',r=>{console.log('HTTP'+r.statusCode);process.exit(0)}).on('error',e=>{console.log('ERR'+e.message);process.exit(1)})"
    const w4 = await SandboxManager.wrapWithSandboxArgv(
      `"${process.execPath}" -e "${js.replace(/"/g, '\\"')}"`, shell.path,
      undefined, undefined, workspace, { commandId: id4 },
    )
    const r4 = await runArgv(w4.argv, w4.env, workspace)
    SandboxManager.unregisterCommandNetworkLists(id4)
    record('T4 白名单放行(argv)', r4.code === 0 && r4.out.includes('HTTP200'), `code=${r4.code} out=${r4.out.slice(0, 300)}`)

    // T5 字符串 wrap：Windows 明确不支持（库直接抛错），预期行为验证。
    // 结论：Windows 收口必须用 wrapWithSandboxArgv + spawn(shell:false)，
    // factory.ts:146 的 execFile+shell 形态在 Windows 需改为 argv spawn。
    let t5pass = false
    try {
      await SandboxManager.wrapWithSandbox('echo x', shell.path, undefined, undefined, { commandId: commandId() })
    } catch (e) {
      t5pass = String(e).includes('not supported on Windows')
    }
    record('T5 字符串wrap在Win被明确拒绝(预期)', t5pass, t5pass ? '库抛错符合预期，阶段1用argv收口' : '未抛预期错误')

    // T6 spawnSandboxed（若实现存在，阶段 1 备选收口 API）
    // T6 spawnSandboxed 仅 mxc 后端可用；srt-win 下明确拒绝（预期）。
    if (typeof (SandboxManager as any).spawnSandboxed === 'function') {
      let t6 = false
      try {
        await (SandboxManager as any).spawnSandboxed('echo x', { cwd: workspace, commandId: commandId() })
      } catch (e) {
        t6 = String(e).includes('mxc')
      }
      console.log(`INFO  T6 spawnSandboxed 在 srt-win 后端${t6 ? '按预期拒绝' : '行为异常'}，阶段 1 用 wrapWithSandboxArgv`)
    }
  } catch (e) {
    console.log(`initialize/wrap 异常（fail-closed）：${e}`)
    record('核心链路', false, String(e).slice(0, 300))
  } finally {
    await SandboxManager.reset().catch(() => {})
    rmSync(root, { recursive: true, force: true })
  }

  const core = results.filter((r) => /^T[1235]/.test(r.name))
  const ok = core.length > 0 && core.every((r) => r.pass)
  console.log('\n===== 结论 =====')
  for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}`)
  console.log(ok
    ? 'Windows 路线：srt 可用，阶段 1 按 argv 收口推进'
    : 'Windows 路线：核心边界未全部通过 → 本期 Windows 走纯审批模式，macOS/Linux 照走 srt')
  process.exitCode = ok ? 0 : 1
}

main().catch((e) => { console.error(e); process.exitCode = 1 })