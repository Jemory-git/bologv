/**
 * 阶段1验收探针：直测 SrtSandboxProvider 的三档语义与写根边界（不入 bundle）。
 * 运行：npx tsx scripts/probe-sandbox-seam.ts
 *
 * 验收：workspace 档根内写✓/相对路径解析到 cwd✓/根外写✗/暂存根写✓/环境变量注入✓；
 * readonly 档根内写✗；off 档 wrap=null 直跑；dispose 后状态复位。
 * Windows 依赖阶段0已安装的 srt-sandbox 账户与 Public 目录的 srt-win.exe。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SrtSandboxProvider } from '../packages/sandbox/srt-provider.ts'
import type { SandboxSpawn, SandboxStatus } from '../packages/sandbox/types.ts'

const results: Array<{ name: string; pass: boolean; detail: string }> = []
function record(name: string, pass: boolean, detail = ''): void {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${detail}`)
}

const ws = mkdtempSync(join(tmpdir(), 'blg-seam-ws-'))
const scratch = mkdtempSync(join(tmpdir(), 'blg-seam-scratch-'))
const outside = mkdtempSync(join(tmpdir(), 'blg-seam-out-'))
let lastStatus: SandboxStatus | undefined
const provider = new SrtSandboxProvider('workspace', undefined, (s) => { lastStatus = s })

/** 按平台生成「写文件」命令：PowerShell Set-Content / POSIX printf。 */
function writeCmd(target: string): string {
  return process.platform === 'win32'
    ? `Set-Content -LiteralPath '${target.replaceAll("'", "''")}' -Value 'seam-ok'`
    : `printf seam-ok > '${target}'`
}

function runWrapped(wrapped: SandboxSpawn, cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolvePromise) => {
    const child: ChildProcess = spawn(wrapped.argv[0] ?? '', wrapped.argv.slice(1), {
      cwd, env: wrapped.env, shell: false, windowsHide: true,
    })
    let out = ''
    let done = false
    const settle = (code: number): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(hard)
      resolvePromise({ code, out })
    }
    const timer = setTimeout(() => child.kill(), 30_000)
    // 兜底：kill 未能终止进程树时强制收尾，探针不挂死。
    const hard = setTimeout(() => { out += '\n[探针兜底超时]'; settle(-1) }, 45_000)
    child.stdout?.on('data', (d: Buffer) => { out += d.toString() })
    child.stderr?.on('data', (d: Buffer) => { out += d.toString() })
    child.on('error', (e) => { out += String(e); settle(-1) })
    child.on('close', (code) => settle(code ?? -1))
  })
}

async function main(): Promise<void> {
  const binShell = process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : (process.env.SHELL ?? '/bin/sh')

  await provider.ensureReady([ws, scratch])
  record('workspace 初始化', provider.status().level === 'active', JSON.stringify(provider.status()))
  if (provider.status().level !== 'active') {
    console.log('初始化失败，后续用例跳过。状态事件：', lastStatus)
    return
  }

  // 根内写 ✓
  const inTarget = join(ws, 'inside.txt')
  const w1 = await provider.wrapCommand(writeCmd(inTarget), { cwd: ws, binShell })
  if (w1 === null) { record('根内写', false, 'wrap 返回 null'); return }
  const r1 = await runWrapped(w1, ws)
  record('根内写成功', r1.code === 0 && existsSync(inTarget), `code=${r1.code} ${r1.out.slice(0, 200)}`)

  // 相对路径解析到 cwd ✓
  // 写受限 token 下 PowerShell 启动时 Set-Location 校验祖先链失败，$PWD 落空到 C:\；
  // provider 前缀（Set-Location 失败时回退 New-PSDrive 挂载工作根 + 覆盖 $PWD 为真实路径）
  // 修正之。验证：模型的相对命令落到 cwd（而非 C:\），且 $PWD 对原生进程显示真实路径。
  const relTarget = join(ws, 'rel.txt')
  const relCmd = process.platform === 'win32'
    ? `Set-Content -LiteralPath 'rel.txt' -Value 'rel'; Get-Item -LiteralPath 'rel.txt' | ForEach-Object { Write-Output $_.FullName }`
    : `printf rel > rel.txt; pwd`
  const wRel = await provider.wrapCommand(relCmd, { cwd: ws, binShell })
  const rRel = wRel === null ? { code: -1, out: 'wrap null' } : await runWrapped(wRel, ws)
  record('相对路径解析到 cwd',
    rRel.code === 0 && existsSync(relTarget) && rRel.out.includes(ws),
    `code=${rRel.code} ${rRel.out.slice(0, 200)}`)

  // 根外写 ✗
  const outTarget = join(outside, 'outside.txt')
  const w2 = await provider.wrapCommand(writeCmd(outTarget), { cwd: ws, binShell })
  const r2 = w2 === null ? { code: -1, out: 'wrap null' } : await runWrapped(w2, ws)
  record('根外写被拒', !existsSync(outTarget), `code=${r2.code} ${r2.out.slice(0, 200)}`)

  // 暂存根写 ✓
  const scratchTarget = join(scratch, 'scratch.txt')
  const w3 = await provider.wrapCommand(writeCmd(scratchTarget), { cwd: scratch, binShell })
  const r3 = w3 === null ? { code: -1, out: 'wrap null' } : await runWrapped(w3, scratch)
  record('暂存根写成功', r3.code === 0 && existsSync(scratchTarget), `code=${r3.code}`)

  // 环境变量注入 ✓（BLG_SCRATCH_DIR 经 PowerShell $env: 前缀 / POSIX env 到达子进程）。
  const echoCmd = process.platform === 'win32'
    ? 'Write-Output $env:BLG_SCRATCH_DIR'
    : 'printf %s "$BLG_SCRATCH_DIR"'
  const w4 = await provider.wrapCommand(echoCmd, { cwd: ws, binShell, env: { BLG_SCRATCH_DIR: scratch } })
  if (process.env.BLG_DEBUG_WRAP === '1' && w4 !== null) {
    console.log('DEBUG argv tail:', JSON.stringify(w4.argv.slice(-6)))
  }
  const r4 = w4 === null ? { code: -1, out: 'wrap null' } : await runWrapped(w4, ws)
  record('环境变量注入', r4.out.includes(scratch), `out=${r4.out.trim().slice(0, 200)}`)

  // readonly 档：会话授权不动（逐命令 denyWrite 压过写授权）；读开放、写被拒。
  await provider.setMode('readonly')
  await provider.ensureReady([ws, scratch])
  record('readonly 初始化', provider.status().level === 'active', JSON.stringify(provider.status()))
  // 读 ✓：workspace 阶段写入的文件仍可读（证明不是启动被拒的假通过）
  const readCmd = process.platform === 'win32'
    ? `Get-Content -LiteralPath '${inTarget.replaceAll("'", "''")}' -Raw`
    : `cat '${inTarget}'`
  const w5r = await provider.wrapCommand(readCmd, { cwd: ws, binShell })
  const r5r = w5r === null ? { code: -1, out: 'wrap null' } : await runWrapped(w5r, ws)
  record('readonly 读成功', r5r.code === 0 && r5r.out.includes('seam-ok'), `code=${r5r.code} ${r5r.out.slice(0, 200)}`)
  // 写 ✗：已授权根内写被拒（code=16 是启动被拒，不算写拒绝，须排除）
  const roTarget = join(ws, 'readonly.txt')
  const w5 = await provider.wrapCommand(writeCmd(roTarget), { cwd: ws, binShell })
  const r5 = w5 === null ? { code: -1, out: 'wrap null' } : await runWrapped(w5, ws)
  record('readonly 根内写被拒',
    r5.code !== 0 && r5.code !== 16 && !existsSync(roTarget),
    `code=${r5.code} ${r5.out.slice(0, 200)}`)

  // off 档：wrap=null（调用方直跑）
  await provider.setMode('off')
  const w6 = await provider.wrapCommand('Write-Output off', { cwd: ws, binShell })
  record('off 档不包裹', w6 === null && provider.status().mode === 'off')

  // dispose：状态复位、持久写根释放
  await provider.dispose()
  record('dispose 完成', true)
}

try {
  await main()
} finally {
  await provider.dispose().catch(() => {})
  for (const dir of [ws, scratch, outside]) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 探针临时目录，best-effort */ }
  }
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
process.exit(failed.length === 0 ? 0 : 1)