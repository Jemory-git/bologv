/**
 * srt 提供方：把三档模式翻译为 @anthropic-ai/sandbox-runtime 的会话配置，
 * 并封装 wrapWithSandboxArgv + spawn(shell:false) 收口（阶段0实测的唯一可用形态）。
 *
 * 平台硬约束（阶段0探针结论，详见计划执行记录）：
 * - Windows：字符串 wrap 不支持；内壳用系统自带 Windows PowerShell 5.x（MSYS bash 在受限令牌下崩溃）；
 *   子进程 env 是全新沙箱账户 profile，宿主变量到不了子进程 → 用 `$env:K='V'; ` 前缀注入；
 *   PowerShell 启动会重新校验 cwd，祖先链无沙箱 ACE 时 Set-Location 失败、$PWD 落空回退 C:\
 *   → 命令前缀先 Set-Location，失败再 New-PSDrive 挂载工作根并覆盖 $PWD 为真实路径；
 *   exe 与内壳必须在沙箱账户可执行的位置（用户 profile 下一律拒绝访问）。
 * - 三档/写根变更必须 reset()+initialize()（Windows 文件系统集合会话态固定）。
 * - initialize 自带依赖与出网围栏探针，失败即抛错 → 降级（fail-closed），不自动弹 UAC。
 * - 持久写根跨 reinit 保留复用（已授权根重授只花一次 DACL 读）；initialize 无 persistentGrants
 *   闸门（2026-12-20 复核源码+实测纠正早期误判）。陈旧根仅在 initialize 成功后后台清理。
 *
 * 阶段3网络语义：network 真传（allowlist＝预置+自定义白名单直放，陌生域经
 * askCallback 送审批；deny-all＝deniedDomains:['*'] 硬拒，先于 ask 判定）。
 * 审批归因依赖 patches/@anthropic-ai+sandbox-runtime 透传的 commandId：按代理连接上的
 * 命令标识精确查 #inflight；缺标识/无对应在飞命令/无审批通道/命令已结束一律拒（fail-closed）。
 * 代理拦普通工具流量非绝对隔离；off 档不包裹自然无网络控制。
 */

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import {
  SandboxManager,
  getWindowsProfileReadStatusAsync,
  getWindowsSandboxUserStatusAsync,
  grantWindowsProfileRead,
  installWindowsSandboxAsync,
  resolveSrtWin,
  type NetworkHostPattern,
  type SandboxRuntimeConfig,
} from '@anthropic-ai/sandbox-runtime'
import { errorMessage } from '@pkg/errors'
import { setShellOverride } from '@pkg/tools'
import {
  PRESET_ALLOWED_DOMAINS,
  type NetworkAskTarget,
  type SandboxInstallState,
  type SandboxMode,
  type SandboxNetworkAsk,
  type SandboxNetworkSettings,
  type SandboxSpawn,
  type SandboxStatus,
  type SandboxWrapOptions,
} from './types.ts'

const execFileAsync = promisify(execFile)

/**
 * 正式部署路径：Public 目录对 Users（含沙箱账户）可读可执行；
 * 用户 profile 下（含 perUser 安装目录）CreateProcess 一律拒绝（阶段0实测）。
 */
const DEFAULT_SRT_WIN_PATH = 'C:\\Users\\Public\\bologv\\bin\\srt-win.exe'
/** 开发期回退（探针环境副本，保留兼容）。 */
const DEV_SRT_WIN_PATH = 'C:\\Users\\Public\\srt-probe\\srt-win.exe'

/**
 * 生产（NODE_ENV 构建期烘焙 + Electron resourcesPath）把安装包内置的 srt-win.exe
 * 部署到正式路径：exe 不能留在 asar（不可执行、沙箱账户不可读）。
 * 大小一致即跳过；先写临时名再 rename，避免半截文件被并发会话执行。
 */
function deploySrtWinFromResources(): void {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (process.env.NODE_ENV !== 'production' || resourcesPath === undefined) return
  const src = join(resourcesPath, 'srt-win', 'srt-win.exe')
  if (!existsSync(src)) return
  try {
    if (existsSync(DEFAULT_SRT_WIN_PATH) && statSync(DEFAULT_SRT_WIN_PATH).size === statSync(src).size) return
    mkdirSync(join(DEFAULT_SRT_WIN_PATH, '..'), { recursive: true })
    const tmp = `${DEFAULT_SRT_WIN_PATH}.new`
    copyFileSync(src, tmp)
    // Windows rename 覆盖已存在目标；被占用时抛错走 catch（下次启动重试）。
    renameSync(tmp, DEFAULT_SRT_WIN_PATH)
    console.log(`[sandbox] srt-win 已部署 -> ${DEFAULT_SRT_WIN_PATH}`)
  } catch (error) {
    console.error(`[sandbox] srt-win 部署失败：${errorMessage(error)}`)
  }
}

/** 默认二进制：正式部署路径优先；缺失回退开发副本（仅开发环境该副本存在）。 */
function defaultSrtWinPath(): string {
  return existsSync(DEFAULT_SRT_WIN_PATH) ? DEFAULT_SRT_WIN_PATH : DEV_SRT_WIN_PATH
}

/** 用户敏感目录：denyRead 默认清单（凭据/密钥/浏览器会话）。 */
function sensitiveDenyRead(): string[] {
  const home = homedir()
  const dirs = [
    join(home, '.ssh'),
    join(home, '.aws'),
    join(home, '.gnupg'),
    join(home, '.azure'),
    join(home, '.kube'),
    join(home, '.config', 'gcloud'),
  ]
  if (process.platform === 'win32') dirs.push(...windowsExtraDenyRead())
  return dirs
}

/** Windows 专属敏感目录（引导进 profile 全局排除后，逐会话 denyRead 可去重为空）。 */
function windowsExtraDenyRead(): string[] {
  const home = homedir()
  const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming')
  const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
  return [
    join(appData, 'GitHub Desktop'),
    join(appData, 'Mozilla', 'Firefox'),
    join(localAppData, 'Google', 'Chrome', 'User Data'),
  ]
}

/**
 * Windows 内壳的环境变量注入前缀（子进程 env 是全新 profile，只能经命令行传入）。
 * PowerShell 用 `$env:K='V'; `（单引号内转义 `'` 为 `''`；PS 5.x 不支持 `&&`）。
 * cmd 用 `set K=V&& `，尾部不留空格避免值带尾随空格；同行后续命令须用 `!K!`
 * 延迟展开（%K% 在整行解析时预展开，拿不到新值）。
 */
function windowsEnvPrefix(shellPath: string, env: Record<string, string> | undefined): string {
  if (env === undefined) return ''
  const powerShell = isPowerShell(shellPath)
  let prefix = ''
  for (const [key, value] of Object.entries(env)) {
    if (powerShell) {
      prefix += `$env:${key}=${psSingleQuote(value)}; `
      continue
    }
    if (value.includes('"')) {
      throw new Error(`环境变量 ${key} 的值含双引号，无法经 cmd 注入沙箱子进程`)
    }
    prefix += `set ${key}=${value}&& `
  }
  return prefix
}

function isPowerShell(shellPath: string): boolean {
  const n = basename(shellPath).toLowerCase()
  return n === 'powershell.exe' || n === 'pwsh.exe'
}

/**
 * PowerShell 单引号字面量：内部 `'` 转义为 `''`。
 */
function psSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

/**
 * Windows 内壳的工作目录定位前缀（仅 PowerShell）。
 *
 * 背景：srt 以 write-restricted token 启动子进程，进程 OS cwd 已由 broker 正确设为
 * 工作目录，但 PowerShell 启动时会重新 Set-Location 校验该路径——它要打开工作目录的
 * 祖先链，而祖先目录通常没有沙箱 ACE（沙箱只在写根本身落 ACE），于是 Set-Location
 * 抛 UnauthorizedAccessException，$PWD 落空回退到 C:\。结果：模型的所有相对路径
 * （Set-Content foo.txt、Get-ChildItem、python script.py …）都解析到 C:\，整体失效。
 * cmd 不受影响因为它直接继承 OS cwd 不重新校验。
 *
 * 修复策略：先尝试 Set-Location 到真实路径（祖先链可读时成功，$PWD 显示真实路径，
 * 零副作用）；失败则回退到 New-PSDrive 直接挂载工作目录根部再 Set-Location 到该
 * 驱动器——只打开工作目录本身（已有写授权 ACE），不解析祖先。回退时 $PWD/
 * Get-Location 会显示 blg:\ 而非真实路径，故再用 Resolve-Path 覆盖 $PWD 为真实
 * PathInfo：模型看到的 $PWD、以及把 $PWD 透传给原生 exe 的参数都变回真实路径，
 * 且不影响相对路径解析（解析靠引擎位置，已由 Set-Location blg: 设定）。
 * 不在祖先链补 (RX) ACE：会让沙箱列出工作目录的兄弟目录名，弱化读隔离。
 */
function windowsCwdPrefix(shellPath: string, cwd: string | undefined): string {
  if (cwd === undefined || !isPowerShell(shellPath)) return ''
  const q = psSingleQuote(cwd)
  return `try { Set-Location -LiteralPath ${q} -ErrorAction Stop } catch { `
    + `$null = New-PSDrive -Name blg -PSProvider FileSystem -Root ${q} -Scope Global; Set-Location blg:; `
    + `$Global:PWD = (Resolve-Path -LiteralPath ${q}) }; `
}

/**
 * Windows denyRead 去重：profile 排除清单（安装期全局落 ACE，跨会话持久）已覆盖的
 * 敏感目录不再逐会话显式 deny——对 Chrome User Data 等巨树重复打/撤 ACE 是
 * initialize/forget 分钟级耗时的根因（2026-12-20 计时实测）。
 * 排除＝未授读，保护不降级；state≠current 或查询失败保留全量（fail-closed）。
 * POSIX 无安装期全局层，denyRead 是唯一读保护，必须全量照传。
 */
async function windowsDenyRead(
  srtWinPath: string | undefined,
  bootstrapped: boolean,
): Promise<{ list: string[]; bootstrapped: boolean }> {
  const all = sensitiveDenyRead()
  if (process.platform !== 'win32') return { list: all, bootstrapped }
  try {
    const srtWin = resolveSrtWin({ path: srtWinPath ?? defaultSrtWinPath() })
    let status = await getWindowsProfileReadStatusAsync({ srtWin })
    let done = bootstrapped
    if (status.state === 'current' && !done) {
      // 一次性把未覆盖的敏感目录并入 profile 全局排除（安装期语义，跨会话持久），
      // 此后逐会话 denyRead 去重为空。profile grant 须无会话持锁：本函数在
      // teardown 之后、initialize 之前调用，满足前提；被拒/失败不重试，
      // 回退逐会话全量 deny（保护不降级，只是慢）。
      const missing = windowsExtraDenyRead().filter(p => !coveredByExclusions(p, status.exclusions))
      if (missing.length > 0) {
        try {
          await grantWindowsProfileRead({ srtWin, exclude: missing, timeoutMs: 300_000 })
          status = await getWindowsProfileReadStatusAsync({ srtWin })
        } catch { /* 回退全量 */ }
      }
      done = true
    }
    if (status.state !== 'current') return { list: all, bootstrapped: done }
    return { list: all.filter(p => !coveredByExclusions(p, status.exclusions)), bootstrapped: done }
  } catch {
    return { list: all, bootstrapped }
  }
}

/** 排除清单覆盖判断：先剥 \\?\ 前缀再滤通配（前缀本身含 ?，先滤会把全部条目误杀）。 */
function coveredByExclusions(p: string, exclusions: readonly string[]): boolean {
  const keys = exclusions
    .map(e => e.replace(/^\\\\\?\\/, ''))
    .filter(e => !e.includes('*') && !e.includes('?'))
    .map(e => e.toLowerCase().replace(/[\\/]+$/, ''))
  const key = p.toLowerCase().replace(/[\\/]+$/, '')
  return keys.some(k => key === k || key.startsWith(`${k}\\`))
}

/** MSVCRT 风格引号化（与 Node spawn shell:false 的 Windows 参数拼接一致）。 */
function quoteWindowsArg(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg
  let out = '"'
  let backslashes = 0
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes += 1
      continue
    }
    if (ch === '"') out += '\\'.repeat(backslashes * 2 + 1) + '"'
    else out += '\\'.repeat(backslashes) + ch
    backslashes = 0
  }
  return out + '\\'.repeat(backslashes * 2) + '"'
}

/** POSIX 单引号包裹（内部单引号用 '\\'' 拼接）。 */
function quotePosixArg(arg: string): string {
  return `'${arg.replaceAll("'", "'\\''")}'`
}

export class SrtSandboxProvider {
  #mode: SandboxMode
  #level: 'active' | 'degraded' = 'degraded'
  /** reinit 过渡标记：期间对外报 initializing，绝不假装 active。 */
  #transitioning = false
  #reason: string | undefined
  readonly #srtWinPath: string | undefined
  readonly #onStatus: (status: SandboxStatus) => void
  /** 已授权写根并集（跨会话累积；reset+initialize 时整体重授）。 */
  readonly #roots = new Set<string>()
  #initialized = false
  /** 初始化失败后置位：不自动重试（每次会话构建都重试会反复弹错误日志），setMode 才重置。 */
  #everFailed = false
  /** 串行化 reinit，避免并发 ensureReady 触发 initialize 冲突。 */
  #queue: Promise<void> = Promise.resolve()
  /** profile 全局排除引导已尝试（成功或失败都不再重试；失败回退逐会话全量 deny）。 */
  #profileBootstrapDone = false
  /** 后台清理串行链（陈旧根 forget、off 档全清），避免与 initialize 并发争锁。 */
  #cleanup: Promise<void> = Promise.resolve()
  #network: SandboxNetworkSettings
  readonly #onNetworkAsk: SandboxNetworkAsk | undefined
  /** 在飞命令登记（网络审批归因候选；命令结束/teardown 时撤销）。 */
  readonly #inflight = new Map<string, {
    command: string
    invocation?: SandboxWrapOptions['invocation']
    signal?: AbortSignal
    controller: AbortController
  }>()
  /** 最近一次会话配置（setNetwork 热更新只换 network 键，文件系统集合不动）。 */
  #lastConfig: SandboxRuntimeConfig | undefined
  /** Windows 组件安装状态（构造时后台探测；installWindows 更新）。 */
  #install: SandboxInstallState = { provisioned: false, needsUpgrade: false, needsInstall: false, installing: false }

  constructor(
    mode: SandboxMode,
    srtWinPath: string | undefined,
    onStatus: (status: SandboxStatus) => void,
    options?: { network?: SandboxNetworkSettings; onNetworkAsk?: SandboxNetworkAsk },
  ) {
    this.#mode = mode
    this.#srtWinPath = srtWinPath
    this.#onStatus = onStatus
    this.#network = options?.network ?? { policy: 'allowlist', allowedDomains: [] }
    this.#onNetworkAsk = options?.onNetworkAsk
    this.#reason = mode === 'off' ? '保护档位为完全放开' : undefined
    // 生产：把安装包内置 exe 部署到 Public 正式路径（幂等，大小一致跳过）。
    if (process.platform === 'win32') deploySrtWinFromResources()
    this.#emit()
    void this.#refreshInstallState()
  }

  /** Windows 组件安装状态查询（无需提权）；非 Windows 恒已就绪。失败按未安装明示。 */
  async #refreshInstallState(): Promise<void> {
    if (process.platform !== 'win32') {
      this.#install = { provisioned: true, needsUpgrade: false, needsInstall: false, installing: false }
      return
    }
    try {
      const srtWin = resolveSrtWin({ path: this.#srtWinPath ?? defaultSrtWinPath() })
      const u = await getWindowsSandboxUserStatusAsync({ srtWin })
      const provisioned = u.provisioned && u.credPresent
      const needsUpgrade = provisioned && u.setupVersion !== undefined && u.markerVersion !== u.setupVersion
      this.#install = {
        ...this.#install,
        provisioned,
        needsUpgrade,
        needsInstall: !provisioned || needsUpgrade,
      }
    } catch (error) {
      // 二进制缺失/查询失败：按未安装处理（UI 提示安装/检查），初始化自会降级明示。
      this.#install = { ...this.#install, provisioned: false, needsUpgrade: false, needsInstall: true }
      console.error(`[sandbox] 组件状态查询失败：${errorMessage(error)}`)
    }
  }

  installState(): SandboxInstallState {
    return this.#install
  }

  /**
   * 一次性安装系统组件：库自提权（一次 UAC）、幂等、事件循环不阻塞。
   * 异步发起立即返回；完成/取消/失败经 #emit 回流（UI 重拉安装状态）。
   */
  installWindows(): void {
    if (process.platform !== 'win32' || this.#install.installing) return
    this.#install = { ...this.#install, installing: true, lastCancelled: undefined, lastError: undefined }
    this.#emit()
    void (async () => {
      try {
        const srtWin = resolveSrtWin({ path: this.#srtWinPath ?? defaultSrtWinPath() })
        const result = await installWindowsSandboxAsync({
          srtWin,
          onProfileGrantProgress: line => console.log(`[sandbox] profile grant: ${line}`),
        })
        if (result.cancelled === true) {
          this.#install = { ...this.#install, installing: false, lastCancelled: true }
        } else {
          const provisioned = result.user.provisioned && result.user.credPresent
          const needsUpgrade = provisioned && result.user.setupVersion !== undefined
            && result.user.markerVersion !== result.user.setupVersion
          this.#install = {
            ...this.#install,
            installing: false,
            provisioned,
            needsUpgrade,
            needsInstall: !provisioned || needsUpgrade,
          }
          // 安装成功后若曾降级，切档重试初始化（用户显式动作语义）。
          if (provisioned && !needsUpgrade && this.#mode !== 'off' && this.#everFailed) {
            this.#everFailed = false
            void this.#reinit()
          }
        }
      } catch (error) {
        this.#install = { ...this.#install, installing: false, lastError: errorMessage(error) }
        console.error(`[sandbox] 组件安装失败：${errorMessage(error)}`)
      }
      this.#emit()
    })()
  }

  status(): SandboxStatus {
    return {
      mode: this.#mode,
      level: this.#mode === 'off' ? 'off' : this.#transitioning ? 'initializing' : this.#level,
      initialized: this.#initialized,
      reason: this.#mode === 'off' ? '保护档位为完全放开（命令不受 OS 强制层约束）' : this.#reason,
      platform: process.platform,
    }
  }

  #emit(): void {
    this.#onStatus(this.status())
  }

  #degrade(reason: string): void {
    this.#transitioning = false
    this.#level = 'degraded'
    this.#reason = reason
    setShellOverride(null)
    this.#emit()
  }

  async setMode(mode: SandboxMode): Promise<void> {
    if (mode === this.#mode) return
    const prev = this.#mode
    this.#mode = mode
    if (mode === 'off') {
      // 先等在飞 reinit 落定（#mode 已置 off，排队中的 doReinit 会早退；在飞的那个
      // 完成后由下方 teardown 收掉），否则它可能在 off 之后把 level 置回 active、残留代理。
      // 再等后台清理结束才 reset+全清，避免 forget 并发争锁；off 档不留持久授权。
      await this.#queue.catch(() => { })
      await this.#cleanup.catch(() => { })
      await this.#teardown()
      if (process.platform === 'win32') await this.#srtWinCli(['acl', 'forget', '--all'])
      this.#degrade('保护档位为完全放开')
      return
    }
    // workspace↔readonly：会话文件系统集合不变（只读经逐命令 denyWrite 实现），
    // 已初始化则零开销切档，免 reset 的授权释放等待；未初始化/曾失败才走 reinit。
    if (prev !== 'off' && this.#initialized && !this.#transitioning && this.#level === 'active') {
      this.#emit()
      return
    }
    // 切档即重试初始化（此前降级不自动重试，切档是用户显式动作）。
    this.#everFailed = false
    await this.#reinit()
  }

  async ensureReady(writeRoots: readonly string[]): Promise<void> {
    if (this.#mode === 'off' || this.#everFailed) return
    let changed = false
    for (const root of writeRoots) {
      if (!this.#roots.has(root)) {
        this.#roots.add(root)
        changed = true
      }
    }
    if (this.#initialized && !changed && !this.#transitioning && this.#level === 'active') return
    await this.#reinit()
  }

  /** 串行 reinit：reset → initialize（持久写根保留复用）；失败降级（不抛错，事件明示）。 */
  #reinit(): Promise<void> {
    this.#queue = this.#queue.then(() => this.#doReinit()).catch(() => { })
    return this.#queue
  }

  async #doReinit(): Promise<void> {
    if (this.#mode === 'off') return
    if (!SandboxManager.isSupportedPlatform()) {
      this.#everFailed = true
      this.#degrade(`平台 ${process.platform} 不支持 OS 沙箱`)
      return
    }
    this.#transitioning = true
    this.#emit()
    try {
      await this.#teardown()
      // 等后台清理链结束再 initialize：forgetStaleRoots 的 acl forget 并发争锁。
      // 清理链从不等待 queue，此处 await 无环。
      await this.#cleanup.catch(() => { })
      // Windows：仅清崩溃残留（best-effort）。持久写根保留复用——initialize 无闸门，
      // 已授权根重授只花一次 DACL 读；热路径 forget 全清曾致每次会话多付 30s+。
      if (process.platform === 'win32') await this.#srtWinCli(['acl', 'recover'])

      await SandboxManager.initialize(await this.#translateConfig(), params => this.#askHost(params))

      this.#initialized = true
      this.#level = 'active'
      this.#reason = undefined
      if (process.platform === 'win32') {
        // 内壳切系统自带 Windows PowerShell 5.x：MSYS bash 在 write-restricted token 下崩溃，
        // PowerShell 位于 System32 对沙箱账户可执行；prompts 的 shell 标签与语法提示经 resolveShell() 自动同步。
        const systemRoot = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows'
        setShellOverride({
          path: join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          kind: 'powershell5',
          label: 'Windows PowerShell 5.x',
        })
      }
      this.#transitioning = false
      this.#emit()
      // 后台清陈旧根（上一进程遗留、不在当前写根并集），不占首条消息路径。
      void this.#forgetStaleRoots()
    } catch (error) {
      this.#initialized = false
      this.#everFailed = true
      // initialize 可能已部分启动代理：立即 reset 清残留。不能留给下次——
      // #teardown 因 initialized=false 会跳过 reset。
      try { await SandboxManager.reset() } catch { /* best-effort */ }
      this.#degrade(`沙箱初始化失败：${errorMessage(error)}`)
    }
  }

  /** 当前网络策略 → srt network 配置（deny-all 用 deniedDomains:['*'] 硬拒，先于 ask）。 */
  #networkConfig(): SandboxRuntimeConfig['network'] {
    if (this.#network.policy === 'deny-all') {
      return { allowedDomains: [], deniedDomains: ['*'] }
    }
    const custom = this.#network.allowedDomains.filter(d => d.trim() !== '')
    return {
      allowedDomains: [...new Set([...PRESET_ALLOWED_DOMAINS, ...custom])],
      deniedDomains: [],
    }
  }

  /**
   * 陌生域裁决：按代理透传的 commandId 查在飞命令 → 交装配层审批通道；
   * 缺标识/无对应命令/无通道/异常一律拒。命令已结束（abort）时审批由 approval 侧结算。
   */
  async #askHost(params: NetworkHostPattern): Promise<boolean | { allow: false; reason: string }> {
    const deny = (reason: string) => ({ allow: false as const, reason })
    if (!this.#onNetworkAsk) return deny('网络审批通道未启用，白名单外访问一律拒绝')
    const commandId = params.commandId
    if (commandId === undefined) return deny('无法归属发起命令（缺少命令标识），网络请求按拒绝处理')
    const entry = this.#inflight.get(commandId)
    if (entry === undefined) return deny('无法归属发起命令，网络请求按拒绝处理')
    const target: NetworkAskTarget = {
      command: entry.command,
      invocation: entry.invocation,
      signal: AbortSignal.any(
        [entry.signal, entry.controller.signal].filter((s): s is AbortSignal => s !== undefined),
      ),
    }
    try {
      const allowed = await this.#onNetworkAsk({ host: params.host, port: params.port, target })
      return allowed === true ? true : deny('用户已拒绝访问该域名，请改用白名单内地址或征询用户')
    } catch (error) {
      if ((error as { name?: string })?.name === 'AbortError') {
        return deny('命令已结束，网络请求按拒绝处理')
      }
      return deny(`网络审批失败：${errorMessage(error)}`)
    }
  }

  /** 三档 → srt 会话配置（网络策略真传；hasNetworkConfig 以 allowedDomains 存在判定）。 */
  async #translateConfig(): Promise<SandboxRuntimeConfig> {
    const roots = [...this.#roots]
    const deny = await windowsDenyRead(this.#srtWinPath, this.#profileBootstrapDone)
    this.#profileBootstrapDone = deny.bootstrapped
    const config: SandboxRuntimeConfig = {
      filesystem: {
        denyRead: deny.list,
        // 会话写根跨 workspace/readonly 恒定：readonly 经 wrapCommand 的逐命令
        // denyWrite 压过会话写授权（Win 支持 per-exec deny；重新授权会触发全树
        // 遍历且对未授权目录连读都没有，exec 以 mapped_drive_cwd 拒启动）。
        allowWrite: roots,
        denyWrite: [],
      },
      network: this.#networkConfig(),
      git: { safeDirectories: roots },
    }
    if (process.platform === 'win32') {
      config.windows = { srtWin: { path: this.#srtWinPath ?? defaultSrtWinPath() } }
    }
    this.#lastConfig = config
    return config
  }

  /**
   * 后台清陈旧持久根（上一进程遗留、不在当前写根并集）：按名 forget，
   * 恢复这些目录的读隔离；失败仅记日志（残留授权仍受会话配置约束）。
   */
  #forgetStaleRoots(): Promise<void> {
    if (process.platform !== 'win32') return Promise.resolve()
    this.#cleanup = this.#cleanup.then(async () => {
      try {
        const srtWin = resolveSrtWin({ path: this.#srtWinPath ?? defaultSrtWinPath() })
        const u = await getWindowsSandboxUserStatusAsync({ srtWin })
        const recorded = u.persistentGrants?.roots ?? []
        // recorded 带 \\?\ 前缀而 #roots 不带：先剥前缀再比较，否则当前根全被误判陈旧、
        // 会话中途写授权被撤（2026-12-20 实测复现）。
        const norm = (p: string) => p.replace(/^\\\\\?\\/, '').toLowerCase().replace(/[\\/]+$/, '')
        const kept = new Set([...this.#roots].map(norm))
        const stale = recorded.filter(r => !kept.has(norm(r)))
        for (const r of stale) await this.#srtWinCli(['acl', 'forget', r])
      } catch { /* best-effort */ }
    }).catch(() => { })
    return this.#cleanup
  }

  /** srt-win CLI（acl forget/recover）；异步避免冻结事件循环，失败不致命（best-effort）。 */
  async #srtWinCli(args: string[]): Promise<void> {
    try {
      const { exe, prependArgs } = resolveSrtWin({ path: this.#srtWinPath ?? defaultSrtWinPath() })
      // 300s：杀清理进程会留孤儿 ACE 拖慢下次 grant；超预算仍失败则记日志明示。
      await execFileAsync(exe, [...prependArgs, ...args], { windowsHide: true, timeout: 300_000 })
    } catch (error) {
      // best-effort：失败记日志；initialize 自身失败会降级明示。
      const e = error as { stderr?: string; stdout?: string }
      console.error(`[sandbox] srt-win ${args.join(' ')} 失败：${errorMessage(error)}`)
      if (e.stderr) console.error(`[sandbox]   stderr: ${e.stderr.trim()}`)
      if (e.stdout) console.error(`[sandbox]   stdout: ${e.stdout.trim()}`)
    }
  }

  async #teardown(): Promise<void> {
    // 在飞审批全部中止（reset 会清库内网络注册表，本地登记同步撤销）。
    for (const entry of this.#inflight.values()) entry.controller.abort()
    this.#inflight.clear()
    if (this.#initialized) {
      await SandboxManager.reset().catch(() => { })
      this.#initialized = false
    }
    this.#lastConfig = undefined
    // 持久写根保留复用（reset 只释放会话级 ACE）；全清仅在 off 档与 dispose。
    setShellOverride(null)
  }

  async wrapCommand(command: string, opts: SandboxWrapOptions): Promise<SandboxSpawn | null> {
    // 过渡态（含其他会话触发的 reinit）：先等初始化队列落定再判定，
    // 避免撞上未初始化的库而失败；最终失败则落入 degraded，由调用方直跑+审批兜底。
    await this.#queue.catch(() => { })
    if (this.#mode === 'off' || this.#level !== 'active' || !this.#initialized) return null
    // level=active 时失败必须抛错（fail-closed），绝不静默直跑。
    const isWin = process.platform === 'win32'
    // PowerShell：先定位工作目录（祖先链不可读时回退 PSDrive 挂载），再注入环境变量，最后跑命令。
    const cmd = isWin
      ? windowsCwdPrefix(opts.binShell, opts.cwd) + windowsEnvPrefix(opts.binShell, opts.env) + command
      : command
    const commandId = randomBytes(16).toString('hex')
    const controller = new AbortController()
    // 逐命令网络白名单（与会话配置同源；setNetwork 热更新时对在飞 id 重注册）。
    SandboxManager.registerCommandNetworkLists(commandId, {
      allowedDomains: this.#networkConfig().allowedDomains,
    })
    this.#inflight.set(commandId, {
      command: command.slice(0, 200),
      invocation: opts.invocation,
      signal: opts.signal,
      controller,
    })
    try {
      // readonly：逐命令 denyWrite 覆盖已授权根（Win 压过会话写授权；POSIX 逐字段
      // 合并进写配置）。读保持开放、写被真实拒绝；不动会话授权，切档零开销。
      // Win：per-exec allowRead/allowWrite 非空即抛错（含与会话同值），只传 denyWrite；
      // 类型要求三字段齐全，断言绕过（运行时按字段 ?? 会话值）。
      // POSIX：类型与运行时都逐字段合并，传全字段（denyRead/allowWrite 与会话同值）。
      const customConfig: Partial<SandboxRuntimeConfig> | undefined = this.#mode === 'readonly'
        ? (isWin
          ? ({ filesystem: { denyWrite: [...this.#roots] } } as Partial<SandboxRuntimeConfig>)
          : { filesystem: { denyRead: sensitiveDenyRead(), allowWrite: [...this.#roots], denyWrite: [...this.#roots] } })
        : undefined
      const result = await SandboxManager.wrapWithSandboxArgv(
        cmd, opts.binShell, customConfig, controller.signal, opts.cwd, { commandId },
      )
      // POSIX：spawn env 可继承（bwrap/seatbelt 不清 env），直接合并注入变量；
      // Windows：result.env 只到 broker 层，子进程变量已经 cmd 前缀注入，原样返回。
      return isWin
        ? { ...result, commandId }
        : { argv: result.argv, env: { ...result.env, ...opts.env }, commandId }
    } catch (error) {
      this.cleanupAfterCommand(commandId)
      throw error
    }
  }

  async wrapArgv(argv: readonly string[], opts: SandboxWrapOptions): Promise<SandboxSpawn | null> {
    // 不在此处按 level 早退：过渡态需要交给 wrapCommand 等待队列后再判定。
    const isWin = process.platform === 'win32'
    const quote = isWin ? quoteWindowsArg : quotePosixArg
    const command = argv.map(quote).join(' ')
    return this.wrapCommand(command, {
      cwd: opts.cwd,
      // Windows 的 argv 引号化按 MSVCRT/cmd 规则实现，内部脚本启动仍走 cmd（不经模型）；shell_exec 用 PowerShell。
      binShell: isWin ? 'cmd' : opts.binShell,
      env: opts.env,
      signal: opts.signal,
      invocation: opts.invocation,
    })
  }

  /** 热更新网络策略：已初始化则 updateConfig（只换 network 键）+ 在飞命令重注册。 */
  setNetwork(network: SandboxNetworkSettings): void {
    this.#network = network
    if (!this.#initialized || !this.#lastConfig) return
    const next = { ...this.#lastConfig, network: this.#networkConfig() }
    SandboxManager.updateConfig(next)
    this.#lastConfig = next
    const allowedDomains = next.network.allowedDomains
    for (const commandId of this.#inflight.keys()) {
      try {
        SandboxManager.registerCommandNetworkLists(commandId, { allowedDomains })
      } catch { /* 非法域条目：保留旧注册，下次 initialize 兜底 */ }
    }
  }

  cleanupAfterCommand(commandId?: string): void {
    if (commandId !== undefined) {
      const entry = this.#inflight.get(commandId)
      if (entry) {
        entry.controller.abort()
        this.#inflight.delete(commandId)
      }
      try {
        SandboxManager.unregisterCommandNetworkLists(commandId)
      } catch { /* 未注册/已 reset：无副作用 */ }
    }
    if (this.#initialized) SandboxManager.cleanupAfterCommand()
  }

  async dispose(): Promise<void> {
    await this.#queue.catch(() => { })
    await this.#cleanup.catch(() => { })
    await this.#teardown()
    // 显式退出不留持久授权（下次启动冷授权一次，换退出后的读隔离）。
    if (process.platform === 'win32') await this.#srtWinCli(['acl', 'forget', '--all'])
  }
}