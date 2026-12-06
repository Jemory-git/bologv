/**
 * 插件树装配：createRoot + 按插件清单逐个 use。
 *
 * 返回 service/context.ts 定义的 Booted，供 Koa server 和生命周期层消费。
 */

import { app } from 'electron'
import { errorMessage } from '@pkg/errors'
import { createRoot } from '@pkg/cordis'
import { SESSION_MANAGER_SERVICE_NAME, type SessionManager } from '@pkg/session'
import { LOOP_REGISTRY_SERVICE_NAME, type LoopRegistry } from '@pkg/loop'
import { LOG_SERVICE_NAME, type LogLevel, type LogService } from '@pkg/log'
import { AGENT_REGISTRY_SERVICE_NAME, type AgentRegistry } from '@pkg/agents'
import { defaultProjectDir, loadModelPreferences, loadModels, loadToolSettings } from '../service/storage/index.ts'
import { readUserSkills } from '../service/storage/skills.ts'
import { resolveWorkingDirForSession } from '../service/working-dir.ts'
import { APP_PATHS } from '../service/paths.ts'
import { kernelManifest } from './kernel-manifest.ts'
import { resolveImageEmbeds } from '../service/references/image-embed.ts'
import { inspectReferencePath, readReferenceBytes, readReferenceText } from '../service/references/files.ts'
import type { AppEvents, Booted } from '../service/context.ts'
import type { ReferenceReaderApi, SystemInfo } from '@pkg/tools'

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

  // 默认项目目录：无活跃会话时的回退值。目录只属于项目，不存在全局工作目录配置。
  const defaultWorkingDir = await defaultProjectDir()
  const sessionsRoot = APP_PATHS.sessionsDir
  // 间接层：tool-manager 在 root.use 期间（sessionManager 尚未 require）就会预解析初始沙箱根，
  // 故用 holder 延后绑定 sessionManager；无活跃会话时回退默认项目目录。
  let sessionManagerRef: SessionManager | null = null
  const getActiveWorkingDir = async (): Promise<string> => {
    const sm = sessionManagerRef
    if (sm === null) return defaultWorkingDir
    const activeId = sm.getActiveId()
    if (activeId === null) return defaultWorkingDir
    return resolveWorkingDirForSession(sm, activeId)
  }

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

  // 应用自身信息：只读快照，供 get_system_info 工具回答「装在哪、配置在哪」。
  const systemInfo: SystemInfo = {
    appVersion: app.getVersion(),
    installDir: APP_PATHS.installDir,
    settingsDir: APP_PATHS.settingsDir,
    sessionsDir: sessionsRoot,
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron ?? '',
    nodeVersion: process.versions.node,
  }

  // 并发装配内核插件：每个插件自行 wait(inject)，顺序与加载结果无关。
  await Promise.all(
    kernelManifest({
      sessionsRoot,
      logsDir: APP_PATHS.logsDir,
      getWorkingDir: getActiveWorkingDir,
      getVendors: loadModels,
      getModelPreferences: loadModelPreferences,
      resolveImageEmbeds,
      toolSettings,
      referenceReader,
      systemInfo,
      loadUserSkills: readUserSkills,
    }).map((plugin) => root.use(plugin.plugin, plugin.config)),
  )

  const sessionManager = root.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
  // 绑定 holder：此后 getActiveWorkingDir 能解析活跃会话的项目目录。
  sessionManagerRef = sessionManager
  const loops = root.require<LoopRegistry>(LOOP_REGISTRY_SERVICE_NAME)
  // agent 注册表由 agent-registry 插件装配并作为服务提供；这里只取用。
  const agents = root.require<AgentRegistry>(AGENT_REGISTRY_SERVICE_NAME)

  return {
    root,
    sessionManager,
    agents,
    loops,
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
