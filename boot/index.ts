/**
 * 插件树装配：createRoot + 按插件清单逐个 use。
 *
 * 返回 service/context.ts 定义的 Booted，供 Koa server 和生命周期层消费。
 */

import { app } from 'electron'
import { errorMessage } from '@pkg/errors'
import { createRoot } from '@pkg/cordis'
import { SESSION_MANAGER_SERVICE_NAME, SESSION_PROJECT_SERVICE_NAME } from '@pkg/session'
import { PROJECT_SERVICE_NAME } from '@pkg/projects'
import { LOOP_REGISTRY_SERVICE_NAME, RUNS_SERVICE_NAME } from '@pkg/loop'
import { LOG_SERVICE_NAME } from '@pkg/log'
import { AGENT_REGISTRY_SERVICE_NAME, RUN_ORCHESTRATOR_SERVICE_NAME } from '@pkg/agents'
import { APPROVAL_SERVICE_NAME, type ApprovalService } from '@pkg/approval/types.ts'
import { SANDBOX_SERVICE_NAME, type SandboxService } from '@pkg/sandbox/types.ts'
import { loadModelPreferences, loadModels, loadSandboxConfig, loadSearchConfig, loadToolSettings, resolveDefaultModelRef } from '../service/storage/index.ts'
import { readUserSkills, removeUserSkill, writeUserSkill } from '../service/storage/skills.ts'
import { APP_PATHS } from '../service/paths.ts'
import { resolveImageEmbeds } from '../service/references/image-embed.ts'
import { inspectReferencePath, readReferenceBytes, readReferenceText } from '../service/references/files.ts'
import { createBrowserApi } from '../service/browser/offscreen.ts'
import { kernelManifest } from './kernel-manifest.ts'

import type { SessionManager, SessionProjectService } from '@pkg/session'
import type { ProjectManager } from '@pkg/projects'
import type { LoopRegistry, Runs } from '@pkg/loop'
import type { LogLevel, LogService } from '@pkg/log'
import type { AgentRegistry, RunOrchestrator } from '@pkg/agents'
import type { ReferenceReaderApi, SystemInfo } from '@pkg/tools'
import type { AppEvents, Booted } from '../service/context.ts'

let booting: Promise<Booted> | undefined

/** 启动插件树；会话和设置落在用户数据目录，安装目录保持只读。 */
async function doBoot(): Promise<Booted> {
  const root = createRoot<AppEvents>()
  // 用集合收集就绪插件：热插拔会反复 active / disposed，数组会积重复项。
  const plugins = new Set<string>()

  // 启动探针 → 日志：pending 在 use() 内同步发射，此刻 log 插件必然尚未就位，
  // 直接 ctx.get 会丢掉全部 boot 期事件；挂到 logReady 上，就绪后按注册顺序补写。
  // log 缺失或超时时静默丢弃，不阻断启动（与其他插件按需取 log 的策略一致）。
  // 写日志时重新取服务、不缓存 logger 句柄：log 停用再启用后，boot 日志要接着写。
  const logReady = root.wait([LOG_SERVICE_NAME]).catch(() => undefined)
  const bootLog = (level: LogLevel, message: string, data?: Record<string, unknown>): void => {
    void logReady.then(() => root.get<LogService>(LOG_SERVICE_NAME)?.logger('boot')[level](message, data))
  }
  root.on('plugin/state', ({ name, state, inject, error }) => {
    switch (state) {
      case 'pending':
        bootLog('info', '插件等待依赖', { plugin: name, inject })
        break
      case 'loading':
        bootLog('info', '插件开始装配', { plugin: name })
        break
      // active 与 disposed 成对：中途停用会把插件名从就绪清单里移除。
      case 'active':
        plugins.add(name)
        bootLog('info', '插件就绪', { plugin: name })
        break
      case 'failed':
        bootLog('error', '插件装配失败', { plugin: name, error: error === undefined ? '' : errorMessage(error) })
        break
      case 'disposed':
        plugins.delete(name)
        bootLog('debug', '插件已停用', { plugin: name })
        break
    }
  })
  // 落盘探针：每个 tool-outcome 都会触发，频率高，故用 debug——默认 info 阈值下不输出，
  // 排查「事件是否真落盘、按什么安全点落盘」时在 log 插件配置里开 level: 'debug'。
  root.on('checkpoint/flushed', (reason) => {
    bootLog('debug', '会话事件已落盘', { reason })
  })
  // 沙箱保护状态：降级必须明示（fail-closed 语义的用户可见出口），就绪记 info。
  root.on('sandbox/status', (status) => {
    if (status.level === 'active') {
      bootLog('info', '沙箱强制层就绪', { mode: status.mode, platform: status.platform })
    } else if (status.level === 'initializing') {
      bootLog('info', '沙箱初始化中', { mode: status.mode })
    } else if (status.level === 'degraded' && !status.initialized && status.reason === undefined) {
      bootLog('info', '沙箱待启动（首条消息时初始化）', { mode: status.mode })
    } else {
      bootLog('warn', '沙箱降级：危险操作审批兜底', { mode: status.mode, reason: status.reason })
    }
  })

  // 项目清单不在 boot 读取：只注入文件与目录，默认项目由项目服务在首次访问时建立。
  const sessionsRoot = APP_PATHS.sessionsDir

  // 并发读取持久化配置（boot 时读一次；models 例外——provider 按请求时点读取）
  const toolSettings = await loadToolSettings()

  // 参考文件读取能力：复用 references 规则读任意绝对路径，注入给 read_file/understand_image 工具。
  const referenceReader: ReferenceReaderApi = {
    inspect: (path) => inspectReferencePath(path),
    readText: async (path) => readReferenceText(await inspectReferencePath(path)),
    readImage2B64: async (path) => {
      const reference = await inspectReferencePath(path)
      const data = await readReferenceBytes(reference)
      return data === null ? null : { mime: reference.mime, data: data.toString('base64') }
    },
  }

  // 无头浏览器能力：Electron 离屏渲染（内存 partition 隔离 + 私网守卫），注入给 browser 工具。
  const browser = createBrowserApi()

  // 应用自身信息：只读快照，供 get_system_info 工具回答「装在哪、配置在哪」。
  const systemInfo: SystemInfo = {
    appVersion: app.getVersion(),
    installDir: APP_PATHS.installDir,
    settingsDir: APP_PATHS.settingsDir,
    sessionsDir: sessionsRoot,
    binariesDir: APP_PATHS.binariesDir,
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron ?? '',
    nodeVersion: process.versions.node,
  }

  // 并发装配内核插件：每个插件自行 wait(inject)，顺序与加载结果无关。
  // 外置 skill 的读写在这里只传纯 I/O；重名校验、归属落盘与写后刷新都归 skill 目录服务。
  await Promise.all(
    kernelManifest({
      sessionsRoot,
      scratchRoot: APP_PATHS.scratchDir,
      logsDir: APP_PATHS.logsDir,
      projectsFile: APP_PATHS.projectsFile,
      defaultProjectDir: APP_PATHS.defaultProjectDir,
      getVendors: loadModels,
      getModelPreferences: loadModelPreferences,
      getSearchConfig: loadSearchConfig,
      getSandboxConfig: loadSandboxConfig,
      resolveModelRef: () => resolveDefaultModelRef('language'),
      resolveImageEmbeds,
      toolSettings,
      referenceReader,
      browser,
      systemInfo,
      readUserSkills,
      saveUserSkill: writeUserSkill,
      removeUserSkill,
    }).map((plugin) => root.use(plugin.plugin, plugin.config)),
  )

  const sessionManager = root.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
  // 项目服务：默认项目在装配时已建立，路由与会话服务共用同一实例。
  const projects = root.require<ProjectManager>(PROJECT_SERVICE_NAME)
  // 会话 → 项目服务：HTTP 路由与工具共用同一实例，不再由组合根延后绑定。
  const sessionProjects = root.require<SessionProjectService>(SESSION_PROJECT_SERVICE_NAME)
  const loops = root.require<LoopRegistry>(LOOP_REGISTRY_SERVICE_NAME)
  const runs = root.require<Runs>(RUNS_SERVICE_NAME)
  // agent 注册表由 agent-registry 插件装配并作为服务提供；这里只取用。
  const agents = root.require<AgentRegistry>(AGENT_REGISTRY_SERVICE_NAME)
  const orchestrator = root.require<RunOrchestrator>(RUN_ORCHESTRATOR_SERVICE_NAME)
  const approval = root.require<ApprovalService>(APPROVAL_SERVICE_NAME)
  const sandbox = root.require<SandboxService>(SANDBOX_SERVICE_NAME)

  return {
    root,
    sessionManager,
    projects,
    sessionProjects,
    agents,
    orchestrator,
    loops,
    runs,
    approval,
    sandbox,
    plugins: [...plugins],
    sessionsRoot,
  }
}

/** 同一个插件树只启动一次；窗口重建时复用。 */
export function ensureBooted(): Promise<Booted> {
  booting ??= doBoot()
  return booting
}

/** teardown 时消费：await root.close() 确保所有会话 flush 落盘后再退出进程。 */
export async function teardown(): Promise<void> {
  const booted = await booting?.catch(() => undefined)
  if (booted === undefined) return
  await booted.root.close()
}
