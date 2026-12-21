/**
 * 内核装配清单：项目、会话、模型、工具、日志、循环与 agent 注册表插件，属于应用而非某个 agent。
 *
 * 所有已实现的 loop 插件都装进来——循环无状态，一个实例可服务同 kind 的所有 agent；
 * executor agent 声明 loopKind，由 dispatch 从注册表取用。新增循环 = 这里加一个插件。
 */

import { mainPluginsPlugin } from '@pkg/main-plugins'
import { logPlugin } from '@pkg/log'
import { loopRegistryPlugin, paeLoopPlugin, raLoopPlugin, runsPlugin } from '@pkg/loop'
import { plugin as languagePlugin } from '@pkg/models/language'
import { plugin as imagePlugin } from '@pkg/models/image'
import { projectManagerPlugin } from '@pkg/projects'
import { checkpointPlugin, sessionManagerPlugin, sessionProjectPlugin } from '@pkg/session'
import { AGENTS, agentRegistryPlugin, dispatchPlugin, orchestratorPlugin, sharedSkillSources } from '@pkg/agents'
import { sandboxPlugin } from '@pkg/sandbox'
import { approvalPlugin } from '@pkg/approval'
import { toolManagerPlugin } from '@pkg/tools'
import { skillsPlugin } from '@pkg/skills'

import type { Plugin } from '@pkg/cordis'
import type { ImageEmbedResolver } from '@pkg/loop'
import type { ModelPreferences, Vendor } from '@pkg/models'
import type { SandboxSettings } from '@pkg/sandbox/types.ts'
import type { BrowserApi, ReferenceReaderApi, SearchConfig, SystemInfo, ToolSettings } from '@pkg/tools'
import type { OwnedSkill, Skill, SkillOwner } from '@pkg/skills'

export interface PluginEntry {
  plugin: Plugin
  config?: Record<string, unknown>
}

/** 装配输入：全部由组合根（boot/index.ts）提供，插件不自行读配置或环境。 */
export interface KernelManifestOptions {
  /** 会话根目录（每个会话一个子目录）。 */
  sessionsRoot: string
  /** 会话暂存共享根目录（每个会话一个子目录；沙箱写根只授权这一个共享根）。 */
  scratchRoot: string
  /** 普通日志目录；日志插件把调用记录写到这里。 */
  logsDir: string
  /** 项目清单文件（projects.json）绝对路径。 */
  projectsFile: string
  /** 默认项目的固定目录；由项目服务托管并确保存在。 */
  defaultProjectDir: string
  /** 厂商配置读取器；provider 按请求时点读取最新配置。 */
  getVendors: () => Promise<Vendor[]>
  /** 搜索配置读取器；web_search 按请求时点读取最新 provider 与 apiKeyEnv。 */
  getSearchConfig: () => Promise<SearchConfig>
  /** 沙箱配置读取器；sandbox 插件装配时读取档位与 srt-win 路径。 */
  getSandboxConfig: () => Promise<SandboxSettings>
  /** 生效模型偏好读取器；图片分发器用它解析默认模型与默认参数。 */
  getModelPreferences: () => Promise<ModelPreferences>
  /** 语言默认模型解析器；dispatch 子会话与 chat 路由共用同一份模型偏好。 */
  resolveModelRef: () => Promise<string | undefined>
  /** 图片内嵌解析器；循环不直接触碰文件系统。 */
  resolveImageEmbeds: ImageEmbedResolver
  /** tools.json 内容；boot 时读一次。 */
  toolSettings: ToolSettings
  /** 参考文件读取器（任意绝对路径），供 read_file / understand_image 使用。 */
  referenceReader: ReferenceReaderApi
  /** 无头浏览器能力（Electron 离屏渲染），供 browser 工具使用。 */
  browser: BrowserApi
  /** 应用自身信息快照，供 get_system_info 工具读取。 */
  systemInfo: SystemInfo
  /** 外置 skill 读取器（用户目录）；每项自带归属（shared 或某 agentId）。 */
  readUserSkills: () => Promise<readonly OwnedSkill[]>
  /** 外置 skill 写入器：只负责落盘并返回目录，重名校验与写后刷新归 skill 目录服务。 */
  saveUserSkill: (skill: Skill, owner: SkillOwner) => Promise<string>
  /** 外置 skill 删除器。 */
  removeUserSkill: (name: string, owner: SkillOwner) => Promise<void>
}

/**
 * 内核插件清单。顺序纯属组织便利：加载是并发的，每个插件按 inject 自行等待服务，
 * 因此任意排列都不会改变加载结果。
 */
export function kernelManifest(options: KernelManifestOptions): PluginEntry[] {
  const { sessionsRoot, scratchRoot, logsDir, projectsFile, defaultProjectDir, getVendors, getSearchConfig, getSandboxConfig, getModelPreferences, resolveModelRef, resolveImageEmbeds, toolSettings, referenceReader, browser, systemInfo, readUserSkills, saveUserSkill, removeUserSkill } = options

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
    // 运行态：所有循环共用的状态出口，UI 的状态显示与刷新恢复都从这里取。
    { plugin: runsPlugin },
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
    // 项目域：会话只记 projectId，名称与工作目录都由项目服务给出；默认项目在此建立。
    { plugin: projectManagerPlugin, config: { file: projectsFile, defaultDir: defaultProjectDir } },
    { plugin: sessionManagerPlugin, config: { sessionsRoot, scratchRoot } },
    // 会话 → 项目：沙箱根、shell cwd、prompt 工作目录都从这里取，避免组合根持有可变绑定。
    { plugin: sessionProjectPlugin },
    { plugin: checkpointPlugin },
    { plugin: languagePlugin, config: { getVendors } },
    { plugin: imagePlugin, config: { getVendors, getModelPreferences } },
    // skill 目录：公共内置 + 各 agent 私有内置 + 外置合并为运行时单例，供 prompt / load_skill / HTTP 共用。
    { plugin: skillsPlugin, config: { sharedSources: sharedSkillSources, agentSources, loadUser: readUserSkills, saveUser: saveUserSkill, removeUser: removeUserSkill } },
    // OS 沙箱：三档保护服务；toolManager inject 它，须先装配。
    { plugin: sandboxPlugin, config: { getSettings: getSandboxConfig } },
    // 窄审批：危险调用执行前送审；inject sandbox 判定保护等级，两个循环 inject 它。
    { plugin: approvalPlugin, config: { getSettings: getSandboxConfig } },
    {
      plugin: toolManagerPlugin,
      config: { enableShell: true, enableBrowser: true, scratchRoot, settings: toolSettings, getModels: getVendors, getSearchConfig, referenceReader, browser, systemInfo },
    },
    // agent 注册表：把静态定义与 skill 目录绑成运行期视图；workingDir 由 chat 路由按会话传入。
    { plugin: agentRegistryPlugin, config: {} },
    // 执行器委托：dispatch_agent 的能力实现；子会话与父会话共用语言默认模型。
    { plugin: dispatchPlugin, config: { resolveModelRef } },
    // 已实现的循环全部装入注册表；agent 按 loopKind 取用。
    { plugin: raLoopPlugin, config: { resolveImageEmbeds } },
    { plugin: paeLoopPlugin, config: { resolveImageEmbeds } },
    // 运行编排：按会话当前 agent 选循环，并在移交后接力开下一轮。
    { plugin: orchestratorPlugin },
  ]
}
