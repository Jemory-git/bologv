/**
 * ToolManager Plugin：统一管理全部工具的生命周期。
 *
 * 职责：
 *   1. 构造 ToolRunContext：模型/图片模型、pickModel 等 boot 时确定；
 *      会话派生能力（沙箱根、暂存目录、读保护）**按会话**解析一次，见 buildSessionTools。
 *   2. 发现 + 实例化：discoverTools() 返回 ToolFactory 清单。顶层只实例化一份「元信息」
 *      （catalog 与 prompt 只读名称与参数），每次 run 再按会话实例化一套执行用实例。
 *   3. 动态计算生效状态：enabled/favorite 由「框架约束 + 用户配置」合并，每次读取时计算，
 *      因此 reload(settings) 即可热更新，无需重建工具实例。
 *   4. 对外暴露三个 Service：ToolRegistry（循环消费，仅启用项）、
 *      ToolCatalog（HTTP 只读，含全部项）、ToolManager（HTTP 热更新）。
 *
 * 为什么执行实例要按会话构建：一次 run 的会话身份在 run 开始时冻结，但后台运行期间
 * 用户可能切走会话。任何「读当前活跃会话」的能力解析都会让工具把文件写进别的项目、
 * 把 skill 写到别的 agent 名下。按会话绑定后，工具实现里不再有可漂移的全局态。
 *
 * config 由 boot/index.ts 注入（保持 plugin 不直接碰文件系统）：
 *   - enableShell：是否暴露 shell 能力
 *   - enableBrowser / browser：是否暴露无头浏览器能力及其 Electron 离屏渲染闭包（boot 构造）
 *   - settings：tools.json 的内容（enabled / favorite）
 *   - getModels：模型配置读取器，供 ctx.pickModel 按请求时点取最新配置
 *   - referenceReader / systemInfo：boot 构造的闭包与快照
 * 工作目录、skills 与 dispatch 不走 config：它们是 Cordis 服务，由 inject + ctx.require 获取
 * （沙箱根来自 session-project，skills 是跨 prompt / load_skill / HTTP 共享的单例，
 * dispatch 是 agents 域提供的执行器委托能力）。
 */

import type { PluginObject } from '@pkg/cordis'
import type { Vendor } from '@pkg/models'
import { LIM_SERVICE_NAME } from '@pkg/models/image/types.ts'
import type { LIMService } from '@pkg/models/image/types.ts'
import { LLM_SERVICE_NAME } from '@pkg/models/language/types.ts'
import type { LLMService } from '@pkg/models/language/types.ts'
import { SANDBOX_SERVICE_NAME, type SandboxService } from '@pkg/sandbox/types.ts'
import { SESSION_MANAGER_SERVICE_NAME, SESSION_PROJECT_SERVICE_NAME, type SessionManager, type SessionProjectService } from '@pkg/session'
import { SKILL_CATALOG_SERVICE_NAME, type SkillCatalogService } from '@pkg/skills'
import { discoverTools } from './discover.ts'
import { buildFsApi, buildShellApi } from './factory.ts'
import { buildScratchApi } from './capabilities/scratch.ts'
import type {
  BrowserApi,
  AgentDispatchApi,
  ModelRequirement,
  ReferenceReaderApi,
  SearchConfig,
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
  AGENT_DISPATCH_SERVICE_NAME,
  TOOL_CATALOG_SERVICE_NAME,
  TOOL_MANAGER_SERVICE_NAME,
  TOOL_REGISTRY_SERVICE_NAME,
} from './types.ts'

interface ManagerConfig {
  enableShell?: boolean
  enableBrowser?: boolean
  /** 会话暂存共享根（沙箱写根之一，不随会话变化）。 */
  scratchRoot: string
  settings?: ToolSettings
  getModels?: () => Promise<Vendor[]>
  getSearchConfig?: () => Promise<SearchConfig>
  referenceReader?: ReferenceReaderApi
  /** 无头浏览器能力闭包（Electron 实现，boot 构造）；enableBrowser 为 true 时才暴露。 */
  browser?: BrowserApi
  /** 应用自身信息快照，供 get_system_info 使用。 */
  systemInfo?: SystemInfo
}

export const toolManagerPlugin: PluginObject = {
  name: 'tool-manager',
  inject: [LLM_SERVICE_NAME, LIM_SERVICE_NAME, SESSION_MANAGER_SERVICE_NAME, SESSION_PROJECT_SERVICE_NAME, SKILL_CATALOG_SERVICE_NAME, AGENT_DISPATCH_SERVICE_NAME, SANDBOX_SERVICE_NAME],
  async apply(ctx, rawConfig) {
    const config = (rawConfig ?? {}) as unknown as ManagerConfig
    if (typeof config.scratchRoot !== 'string' || config.scratchRoot === '') {
      throw new Error('tool-manager: 缺少必需的配置项 scratchRoot')
    }
    const llm = ctx.require<LLMService>(LLM_SERVICE_NAME)
    // 图片模型服务：manifest 中 imagePlugin 与本插件并发加载，inject 等待其 provide 后再取。
    const lim = ctx.require<LIMService>(LIM_SERVICE_NAME)
    // 会话服务：会话身份、暂存目录与模型日志都按会话解析；工具层不持有会话状态。
    const sessionManager = ctx.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
    // 会话项目服务：沙箱根 = 该 run 所属会话的项目目录；项目被删时回退默认项目，因此始终可解析。
    const sessionProject = ctx.require<SessionProjectService>(SESSION_PROJECT_SERVICE_NAME)
    // skill 目录：与 prompt 构建、HTTP 共用同一份单例；外置 skill reload 后这里即刻可见。
    const skills = ctx.require<SkillCatalogService>(SKILL_CATALOG_SERVICE_NAME)
    // 执行器委托：dispatch_agent 据此渲染目录并转发运行；实现归 agents 域（dispatchPlugin）。
    const dispatch = ctx.require<AgentDispatchApi>(AGENT_DISPATCH_SERVICE_NAME)
    // OS 沙箱：shell / scratch 的执行包裹与写根授权都经它；降级状态由 sandbox/status 事件明示。
    const sandbox = ctx.require<SandboxService>(SANDBOX_SERVICE_NAME)

    // 用户配置（可热更新）；框架约束来自 Tool 定义本身，不在此处。
    let currentSettings: ToolSettings = config.settings ?? {}

    // 生效状态：框架约束优先于用户配置。
    const effectiveEnabled = (t: Tool): boolean =>
      t.disableable === false ? true : (currentSettings[t.name]?.enabled ?? true)
    const effectiveFavorite = (t: Tool): boolean =>
      t.favoriteEditable === false ? (t.fixedFavorite ?? false) : (currentSettings[t.name]?.favorite ?? false)

    const pickModel = async (requirement: ModelRequirement): Promise<string | undefined> => {
      const vendors = (await config.getModels?.()) ?? []
      for (const v of vendors) {
        for (const m of v.models) {
          if (m.category === requirement.category && m.inputModalities.includes(requirement.inputModality)) {
            return m.id
          }
        }
      }
      return undefined
    }

    /** 工具清单只发现一次；实例化按需进行（元信息一份 + 每次 run 每会话一套）。 */
    const factories = discoverTools()

    // 元信息实例：catalog 与 prompt 只看名称 / 参数，不执行；会话派生能力在这里缺席。
    const discovered: Tool[] = []

    // 顶层注册表：仅供只读枚举；执行必须走 forSession，否则会话身份无处冻结。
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
      forSession: (sessionId) => buildSessionTools(sessionId),
    }

    /**
     * 按会话构建一套执行用工具实例：会话身份在 run 开始时冻结，沙箱根、暂存目录、读保护
     * 因此一次性解析为常量注入，整个 run 不再重读「当前活跃会话 / 当前项目」。
     * 按 run 构建、run 结束即弃，不做跨会话缓存，避免长期驻留。
     */
    async function buildSessionTools(sessionId: string): Promise<ToolRegistry> {
      // 项目目录与暂存目录都是「会话 → 固定值」：删除入口均有运行态保护（409），run 期间不会换根。
      const projectDir = (await sessionProject.projectOf(sessionId)).dir
      const scratchDir = await sessionManager.ensureScratchDir(sessionId)
      // 写根并集授权（懒初始化）：项目根 + 共享暂存根。共享根不随会话变化，
      // 新会话不会触发沙箱重建；失败降级且已发 sandbox/status 事件，不阻断会话构建。
      await sandbox.ensureReady([projectDir, config.scratchRoot]).catch(() => { })
      const sessionTools: Tool[] = []
      const scoped: ToolRegistry = {
        list: () => sessionTools.filter((t) => effectiveEnabled(t)),
        get: (name) => {
          const t = sessionTools.find((x) => x.name === name)
          return t && effectiveEnabled(t) ? t : undefined
        },
        isFavorite: (name) => {
          const t = sessionTools.find((x) => x.name === name)
          return t ? effectiveFavorite(t) : false
        },
        // 同会话直接复用；不同会话回落到重建，保证嵌套调用也不会拿错身份。
        forSession: (id) => (id === sessionId ? Promise.resolve(scoped) : buildSessionTools(id)),
      }

      const runCtx: ToolRunContext = {
        llm,
        lim,
        // 本会话模型日志：工具内部调 llm / lim 时透传两路句柄（http 写 http.log，model 写 model.log）。
        logs: sessionManager.modelCallLogs(sessionId),
        fs: buildFsApi(projectDir),
        // shell 与 scratch 共用同一个暂存根：命令里的 BLG_SCRATCH_DIR 就是本 run 的暂存目录。
        shell: config.enableShell === true ? buildShellApi(projectDir, scratchDir, sandbox) : undefined,
        browser: config.enableBrowser === true ? config.browser : undefined,
        scratch: buildScratchApi(scratchDir, sandbox),
        sandbox,
        tools: scoped,
        pickModel,
        getSearchConfig: config.getSearchConfig,
        referenceReader: config.referenceReader,
        systemInfo: config.systemInfo,
        // 与 fs / shell 同源：报告给模型的目录就是工具实际生效的目录。
        workingDir: projectDir,
        skills,
        dispatch,
      }

      for (const factory of factories) sessionTools.push(factory(runCtx))
      return scoped
    }

    // 元信息 ctx：只给「构造时不执行」的工具定义用；误在元信息实例上执行会得到能力缺失的明确报错。
    const metaCtx: ToolRunContext = {
      llm,
      lim,
      tools: registry,
      pickModel,
      getSearchConfig: config.getSearchConfig,
      referenceReader: config.referenceReader,
      systemInfo: config.systemInfo,
      skills,
      // dispatch_agent 的 description 在构造时渲染执行器目录，元信息实例同样需要。
      dispatch,
    }

    for (const factory of factories) discovered.push(factory(metaCtx))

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
