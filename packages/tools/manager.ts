/**
 * ToolManager Plugin：统一管理全部工具的生命周期。
 *
 * 职责：
 *   1. 构造 ToolRunContext（llm/lim/fs/shell/tools/pickModel 均 boot 时确定，不随对话变化）。
 *   2. 发现 + 实例化：discoverTools() 返回 ToolFactory 清单，逐个传入 ctx 实例化一次。
 *   3. 动态计算生效状态：enabled/favorite 由「框架约束 + 用户配置」合并，每次读取时计算，
 *      因此 reload(settings) 即可热更新，无需重建工具实例。
 *   4. 对外暴露三个 Service：ToolRegistry（循环消费，仅启用项）、
 *      ToolCatalog（HTTP 只读，含全部项）、ToolManager（HTTP 热更新）。
 *
 * config 由 boot/index.ts 注入（保持 plugin 不直接碰文件系统）：
 *   - getWorkingDir：返回当前活跃会话项目目录的解析器（优先；切换项目后 fs/shell 即刻落在新目录）
 *   - rootDir：静态沙箱根（仅当未提供 getWorkingDir 时使用，如测试场景）
 *   - enableShell：是否暴露 shell 能力
 *   - settings：tools.json 的内容（enabled / favorite）
 *   - getModels：模型配置读取器，供 ctx.pickModel 按请求时点取最新配置
 *   - referenceReader / systemInfo：boot 构造的闭包与快照
 * hasReadFile 与 skills 不走 config：它们是 Cordis 服务，由 inject + ctx.require 获取
 * （hasReadFile 的数据源在会话域，skills 是跨 prompt / load_skill / HTTP 共享的单例）。
 */

import type { PluginObject } from '@pkg/cordis'
import type { Vendor } from '@pkg/models'
import { LIM_SERVICE_NAME } from '@pkg/models/image/types.ts'
import type { LIMService } from '@pkg/models/image/types.ts'
import { LLM_SERVICE_NAME } from '@pkg/models/language/types.ts'
import type { LLMService } from '@pkg/models/language/types.ts'
import { SESSION_MANAGER_SERVICE_NAME, type SessionManager } from '@pkg/session'
import { SKILL_CATALOG_SERVICE_NAME, type SkillCatalogService } from '@pkg/skills'
import { discoverTools } from './discover.ts'
import { buildFsApi, buildShellApi } from './factory.ts'
import { buildScratchApi } from './scratch.ts'
import type {
  ReferenceReaderApi,
  SystemInfo,
  Tool,
  ToolCatalog,
  ToolCatalogItem,
  ToolManager,
  ToolRegistry,
  ToolRunContext,
  ToolSettings,
} from './types.ts'
import {
  TOOL_CATALOG_SERVICE_NAME,
  TOOL_MANAGER_SERVICE_NAME,
  TOOL_REGISTRY_SERVICE_NAME,
} from './types.ts'

interface ManagerConfig {
  /** 静态沙箱根：仅当未提供 getWorkingDir 时使用（测试场景）。 */
  rootDir?: string
  /** 动态工作目录解析器：每次返回当前活跃会话的项目目录，切换后即刻生效。优先于 rootDir。 */
  getWorkingDir?: () => Promise<string>
  enableShell?: boolean
  settings?: ToolSettings
  getModels?: () => Promise<Vendor[]>
  referenceReader?: ReferenceReaderApi
  /** 应用自身信息快照，供 get_system_info 使用。 */
  systemInfo?: SystemInfo
}

export const toolManagerPlugin: PluginObject = {
  name: 'tool-manager',
  inject: [LLM_SERVICE_NAME, LIM_SERVICE_NAME, SESSION_MANAGER_SERVICE_NAME, SKILL_CATALOG_SERVICE_NAME],
  async apply(ctx, rawConfig) {
    const config = (rawConfig ?? {}) as ManagerConfig
    // 优先动态解析器；未提供时回退静态 rootDir（测试）。两者都无则 fs/shell/hasReadFile 全关闭。
    // staticRoot 提为常量，使闭包内窄化生效（config.rootDir 在闭包中不会被窄化）。
    const staticRoot = config.rootDir
    const resolveRoot: (() => Promise<string>) | undefined =
      config.getWorkingDir ?? (staticRoot !== undefined ? () => Promise.resolve(staticRoot) : undefined)
    // 预解析一次：作为 fs.rootDir getter 的非空初值，并据此判断 fs/shell 是否启用。
    const initialRoot = resolveRoot !== undefined ? await resolveRoot() : undefined
    const llm = ctx.require<LLMService>(LLM_SERVICE_NAME)
    // 图片模型服务：manifest 中 imagePlugin 与本插件并发加载，inject 等待其 provide 后再取。
    const lim = ctx.require<LIMService>(LIM_SERVICE_NAME)
    // 会话服务：hasReadFile 从活跃会话事件日志查「是否已读过」，数据源归会话域，工具不持有会话状态。
    const sessionManager = ctx.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
    // skill 目录：与 prompt 构建、HTTP 共用同一份单例；外置 skill reload 后这里即刻可见。
    const skills = ctx.require<SkillCatalogService>(SKILL_CATALOG_SERVICE_NAME)

    // 用户配置（可热更新）；框架约束来自 Tool 定义本身，不在此处。
    let currentSettings: ToolSettings = config.settings ?? {}

    // 生效状态：框架约束优先于用户配置。
    const effectiveEnabled = (t: Tool): boolean =>
      t.disableable === false ? true : (currentSettings[t.name]?.enabled ?? true)
    const effectiveFavorite = (t: Tool): boolean =>
      t.favoriteEditable === false ? (t.fixedFavorite ?? false) : (currentSettings[t.name]?.favorite ?? false)

    // 已发现工具（实例化一次，热更新只改过滤策略）。闭包供 registry/catalog 动态读取。
    const discovered: Tool[] = []

    // 注册表只读视图：仅启用项；供循环与 ctx.tools 消费。
    const registry: ToolRegistry = {
      list: () => discovered.filter((t) => effectiveEnabled(t)),
      get: (name) => {
        const t = discovered.find((x) => x.name === name)
        return t && effectiveEnabled(t) ? t : undefined
      },
      isFavorite: (name) => {
        const t = discovered.find((x) => x.name === name)
        return t ? effectiveFavorite(t) : false
      },
    }

    // 会话暂存目录：根按活跃会话动态解析，无活跃会话时返回 null（各操作给出明确错误）。
    const resolveScratchDir = async (): Promise<string | null> => {
      const id = sessionManager.getActiveId()
      return id === null ? null : sessionManager.ensureScratchDir(id)
    }

    // 构造 ctx（boot 时一次）。tools 视图即 registry；pickModel 按请求时点读最新模型配置。
    const runCtx: ToolRunContext = {
      llm,
      lim,
      fs: resolveRoot !== undefined ? buildFsApi(resolveRoot, initialRoot!) : undefined,
      // shell 与 scratch 共用同一解析器：命令里的 BLG_SCRATCH_DIR 始终指向当前会话暂存目录。
      shell: config.enableShell === true && resolveRoot !== undefined
        ? buildShellApi(resolveRoot, resolveScratchDir)
        : undefined,
      scratch: buildScratchApi(resolveScratchDir),
      tools: registry,
      pickModel: async (requirement) => {
        const vendors = (await config.getModels?.()) ?? []
        for (const v of vendors) {
          for (const m of v.models) {
            if (m.category === requirement.category && m.inputModalities.includes(requirement.inputModality)) {
              return m.id
            }
          }
        }
        return undefined
      },
      referenceReader: config.referenceReader,
      // 每次调用解析最新根：切换项目后，写保护检查基于新项目目录。
      hasReadFile: resolveRoot !== undefined
        ? (absolutePath) => resolveRoot().then((wd) => sessionManager.hasReadFile(wd, absolutePath))
        : undefined,
      systemInfo: config.systemInfo,
      // 与 fs / shell 同一个解析器：报告给模型的目录必须就是工具实际生效的目录。
      workingDir: resolveRoot,
      skills,
    }

    // 发现 + 实例化。每个工厂拿到同一份 ctx，能力构造时绑定。
    for (const factory of discoverTools()) {
      discovered.push(factory(runCtx))
    }

    const toCatalogItem = (t: Tool): ToolCatalogItem => ({
      name: t.name,
      uiName: t.uiName,
      description: t.description,
      parameters: t.parameters,
      enabled: effectiveEnabled(t),
      favorite: effectiveFavorite(t),
      disableable: t.disableable !== false,
      favoriteEditable: t.favoriteEditable !== false,
    })

    ctx.provide<ToolRegistry>(TOOL_REGISTRY_SERVICE_NAME, registry)

    // catalog 含全部已发现工具（含禁用项），供 UI 查看与重新启用。
    ctx.provide<ToolCatalog>(TOOL_CATALOG_SERVICE_NAME, {
      list: () => discovered.map(toCatalogItem),
      get: (name) => {
        const t = discovered.find((x) => x.name === name)
        return t ? toCatalogItem(t) : undefined
      },
    })

    // 热更新：替换用户配置即可，生效状态下次读取时自动重算。
    ctx.provide<ToolManager>(TOOL_MANAGER_SERVICE_NAME, {
      reload(settings) {
        currentSettings = settings
      },
    })
  },
}
