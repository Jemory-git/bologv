/**
 * 内核装配清单：会话、模型、工具、日志、循环与 agent 注册表插件，属于应用而非某个 agent。
 *
 * 所有已实现的 loop 插件都装进来——循环无状态，一个实例可服务同 kind 的所有 agent；
 * agent 只声明 loopKind，由组合根从注册表取用。新增循环 = 这里加一个插件。
 */

import type { Plugin } from '@pkg/cordis'
import { mainPluginsPlugin } from '@pkg/main-plugins'
import { logPlugin } from '@pkg/log'
import type { ModelPreferences, Vendor } from '@pkg/models'
import type { ReferenceReaderApi, SystemInfo, ToolSettings } from '@pkg/tools'
import { loopRegistryPlugin, raLoopPlugin, type ImageEmbedResolver } from '@pkg/loop'
import { plugin as languagePlugin } from '@pkg/models/language'
import { plugin as imagePlugin } from '@pkg/models/image'
import { checkpointPlugin, sessionManagerPlugin } from '@pkg/session'
import { AGENTS, agentRegistryPlugin, sharedSkillSources } from '@pkg/agents'
import { toolManagerPlugin } from '@pkg/tools'
import { skillsPlugin, type Skill } from '@pkg/skills'

export interface PluginEntry {
  plugin: Plugin
  config?: Record<string, unknown>
}

/** 装配输入：全部由组合根（boot/index.ts）提供，插件不自行读配置或环境。 */
export interface KernelManifestOptions {
  /** 会话根目录（每个会话一个子目录）。 */
  sessionsRoot: string
  /** 普通日志目录；日志插件把调用记录写到这里。 */
  logsDir: string
  /** 动态工作目录解析器：每次返回当前活跃会话的项目目录，切换后 fs/shell 即刻落在新目录。 */
  getWorkingDir: () => Promise<string>
  /** 厂商配置读取器；provider 按请求时点读取最新配置。 */
  getVendors: () => Promise<Vendor[]>
  /** 生效模型偏好读取器；图片分发器用它解析默认模型与默认参数。 */
  getModelPreferences: () => Promise<ModelPreferences>
  /** 图片内嵌解析器；循环不直接触碰文件系统。 */
  resolveImageEmbeds: ImageEmbedResolver
  /** tools.json 内容；boot 时读一次。 */
  toolSettings: ToolSettings
  /** 参考文件读取器（任意绝对路径），供 read_file / understand_image 使用。 */
  referenceReader: ReferenceReaderApi
  /** 应用自身信息快照，供 get_system_info 工具读取。 */
  systemInfo: SystemInfo
  /** 外置 skill 读取器（用户目录）；当前阶段用户自定义全部归公共。 */
  loadUserSkills: () => Promise<readonly Skill[]>
}

/**
 * 内核插件清单。顺序纯属组织便利：加载是并发的，每个插件按 inject 自行等待服务，
 * 因此任意排列都不会改变加载结果。
 */
export function kernelManifest(options: KernelManifestOptions): PluginEntry[] {
  const { sessionsRoot, logsDir, getWorkingDir, getVendors, getModelPreferences, resolveImageEmbeds, toolSettings, referenceReader, systemInfo, loadUserSkills } = options

  // 聚合各 agent 声明的私有内置 skill 源（按 agentId 分组）；公共内置源直接取自 shared。
  // skills 包不能 import agents（会成环），因此由组合根在编译期静态聚合后经 config 注入。
  const agentSources: Record<string, readonly string[]> = {}
  for (const agent of AGENTS) {
    if (agent.skillSources && agent.skillSources.length > 0) {
      agentSources[agent.id] = agent.skillSources
    }
  }

  return [
    // 循环注册表：各 loop 插件向它注册自己，必须先于任何 loop 插件可用。
    { plugin: loopRegistryPlugin },
    // 主进程插件注册表：日志是第一个可运行时启停的插件示例。
    {
      plugin: mainPluginsPlugin,
      config: {
        entries: [
          {
            label: '日志',
            description: '结构化日志落盘（NDJSON）',
            plugin: logPlugin,
            config: { dir: logsDir },
            defaultEnabled: true,
          },
        ],
      },
    },
    { plugin: sessionManagerPlugin, config: { sessionsRoot } },
    { plugin: checkpointPlugin },
    { plugin: languagePlugin, config: { getVendors } },
    { plugin: imagePlugin, config: { getVendors, getModelPreferences } },
    // skill 目录：公共内置 + 各 agent 私有内置 + 外置合并为运行时单例，供 prompt / load_skill / HTTP 共用。
    { plugin: skillsPlugin, config: { sharedSources: sharedSkillSources, agentSources, loadUser: loadUserSkills } },
    {
      plugin: toolManagerPlugin,
      config: { getWorkingDir, enableShell: true, settings: toolSettings, getModels: getVendors, referenceReader, systemInfo },
    },
    // agent 注册表：把静态定义与 skill 目录绑成运行期视图；workingDir 由 chat 路由按会话传入。
    { plugin: agentRegistryPlugin, config: {} },
    // 已实现的循环全部装入注册表；agent 按 loopKind 取用。
    { plugin: raLoopPlugin, config: { resolveImageEmbeds } },
  ]
}
