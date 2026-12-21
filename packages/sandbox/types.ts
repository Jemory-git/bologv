/**
 * 沙箱域契约：三档保护模式 + SandboxService 接口 + 状态事件。
 *
 * 三档：readonly（全盘只读）/ workspace（默认，项目+暂存双根可写）/ off（不包裹，直跑）。
 * 保护等级：active（OS 强制层生效）/ degraded（不可用，危险操作审批兜底，UI 必须明示）/
 * initializing（reset→initialize 过渡中，不视为生效；新命令等待初始化落定，危险操作逐次征询）/
 * off（用户显式关闭）。initialized 区分「待启动」（懒初始化，首条消息触发）与「曾失败」。
 * 审批策略是另一层（approval 域），不混入本状态；降级态危险必审是运行时决策，非状态合并。
 * fail-closed：level=active 时 wrap 失败必须抛错，绝不静默直跑；降级只发生在
 * ensureReady 探测失败时，且发 sandbox/status 事件明示。
 */

import type { SessionPayload } from '@pkg/session/types.ts'

/** 保护档位。 */
export type SandboxMode = 'readonly' | 'workspace' | 'off'

/**
 * 网络策略（阶段3）：deny-all＝全部出网走审批；allowlist（缺省）＝预置+自定义
 * 白名单直放，陌生域走审批。审批不可用（降级/服务缺失）时陌生域一律拒（fail-closed）。
 */
export interface SandboxNetworkSettings {
  policy: 'deny-all' | 'allowlist'
  /** 自定义追加域（与预置合并；仅 allowlist 策略生效）。 */
  allowedDomains: string[]
}

/** 预置放行域：包管理/代码托管下载等开发常用出网目标。 */
export const PRESET_ALLOWED_DOMAINS: readonly string[] = [
  'registry.npmjs.org',
  'pypi.org',
  'files.pythonhosted.org',
  'github.com',
  '*.githubusercontent.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
]

/** 工具调用身份（网络审批卡的归属与落盘依据；缺身份的网络请求一律拒）。 */
export interface SandboxInvocation {
  sessionId: string
  callId: string
  step: number
  /** 落盘会话事件（审批 requested/decided）。 */
  record: (payload: SessionPayload) => void
  /** UI 等待态回流（可选）。 */
  setWaiting?: (waiting: boolean) => void
}

/** 陌生域审批的在飞候选（并行调用时可能多个；审批卡列全部候选）。 */
export interface NetworkAskCandidate {
  /** 命令文本（截断展示用）。 */
  command: string
  invocation?: SandboxInvocation
  /** 命令级取消信号（命令结束→审批中止按拒绝处理）。 */
  signal?: AbortSignal
}

/** 陌生域裁决回调（由装配层接 approval.gateNetwork）；true 放行，对象＝拒绝+理由。 */
export type SandboxNetworkAsk = (input: {
  host: string
  port: number | undefined
  candidates: NetworkAskCandidate[]
}) => Promise<boolean | { allow: false; reason: string }>

/** 保护等级：强制层生效 / 降级（待启动或不可用）/ 初始化过渡 / 显式关闭。 */
export type SandboxLevel = 'active' | 'degraded' | 'initializing' | 'off'

/** 当前保护状态快照。 */
export interface SandboxStatus {
  mode: SandboxMode
  level: SandboxLevel
  /** 本进程内是否完成过初始化；false 且无 reason＝待启动（首条消息时生效），有 reason＝失败。 */
  initialized: boolean
  /** 降级原因（初始化失败/平台不支持/曾初始化后降级时必有；待启动态无）。 */
  reason?: string
  platform: NodeJS.Platform
}

/** 包裹产物：直接喂给 spawn(argv[0], argv.slice(1), { shell:false, env })。 */
export interface SandboxSpawn {
  argv: string[]
  env: NodeJS.ProcessEnv
  /** 命令标识：cleanupAfterCommand(commandId) 撤销本命令的网络注册与在飞登记。 */
  commandId?: string
}

/** wrap 选项：cwd 为沙箱工作目录，binShell 为内壳路径，env 为需注入子进程的变量。 */
export interface SandboxWrapOptions {
  cwd: string
  binShell: string
  env?: Record<string, string>
  /** 运行取消信号（会话中止/超时）；与命令级信号合并。 */
  signal?: AbortSignal
  /** 调用身份（网络审批归属）；缺失时陌生域请求直接拒。 */
  invocation?: SandboxInvocation
}

/** 沙箱配置存储形状（sandbox.json）。 */
export interface SandboxSettings {
  mode: SandboxMode
  /** Windows srt-win.exe 路径（须在沙箱账户可执行的位置）；缺省用开发期 Public 副本。 */
  srtWinPath?: string
  /**
   * 窄审批策略：ask-dangerous 危险项送审（缺省）；auto 自动放行。
   * 降级态（level=degraded 且非 off 档）危险项必审，auto 不可绕过。
   * 词汇由 @pkg/approval 派生消费（ApprovalPolicy），单一来源在这里。
   */
  approvalPolicy?: 'ask-dangerous' | 'auto'
  /** 网络策略（缺省 allowlist+预置表；见 SandboxNetworkSettings）。 */
  network?: SandboxNetworkSettings
}

/** Windows 系统组件安装状态（沙箱账户/WFP 围栏；安装需一次管理员确认）。 */
export interface SandboxInstallState {
  /** 沙箱账户已建且凭据可读。 */
  provisioned: boolean
  /** 已装但版本戳与本 srt-win 要求不符：需重装升级。 */
  needsUpgrade: boolean
  /** 未安装或需升级（UI 据此显示安装按钮）。 */
  needsInstall: boolean
  /** 安装进行中（一次 UAC 等待 + 授权，可能分钟级）。 */
  installing: boolean
  /** 最近一次安装被用户在 UAC 取消（可稍后重试，不是错误）。 */
  lastCancelled?: boolean
  /** 最近一次安装失败原因（降级审批兜底）。 */
  lastError?: string
}

/** 沙箱服务：按会话确保写根就绪，把命令/argv 包裹成受限进程。 */
export interface SandboxService {
  status(): SandboxStatus
  /** 切换档位；触发重新初始化（失败降级并发事件）。 */
  setMode(mode: SandboxMode): Promise<void>
  /** 确保写根并集已授权（懒初始化；off 档 no-op）。失败降级，不抛错。 */
  ensureReady(writeRoots: readonly string[]): Promise<void>
  /**
   * 包裹整条 shell 命令。off/降级档返回 null（调用方直跑）；
   * 过渡态内部等待当前 reinit 落定后再判定；level=active 时内部失败抛错（fail-closed）。
   */
  wrapCommand(command: string, opts: SandboxWrapOptions): Promise<SandboxSpawn | null>
  /** 包裹 argv（不经 shell 语义，逐 token 引号化后走 wrapCommand）。语义同上。 */
  wrapArgv(argv: readonly string[], opts: SandboxWrapOptions): Promise<SandboxSpawn | null>
  /** 热更新网络策略（已初始化则 updateConfig+重注册在飞命令；未初始化留给下次 initialize）。 */
  setNetwork(network: SandboxNetworkSettings): void
  /**
   * 每条命令结束后调用（Linux bwrap 挂载点清理）。传 commandId 时先中止本命令的
   * 在飞网络审批并撤销其网络注册；不传保持旧语义。
   */
  cleanupAfterCommand(commandId?: string): void
  /**
   * Windows 一次性安装系统组件（自提权，一次 UAC；幂等）。异步发起立即返回，
   * 结果经 sandbox/status 回流；UAC 取消不算错误。非 Windows no-op。
   */
  installWindows(): void
  /** Windows 组件安装状态（GET /api/settings/sandbox 附带）；非 Windows 恒已就绪。 */
  installState(): SandboxInstallState
  /** 释放会话授权与持久写根（应用退出/插件停用时）。 */
  dispose(): Promise<void>
}

export const SANDBOX_SERVICE_NAME = 'sandbox'

/** 沙箱域事件：保护状态变化（装配层据此写日志，UI 据此显示徽标）。 */
export interface SandboxEvents {
  'sandbox/status': SandboxStatus
}