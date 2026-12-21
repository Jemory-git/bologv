/**
 * 应用目录布局：所有 app.getPath / getAppPath 派生路径的唯一出处。
 *
 * 集中理由：这些路径分别决定「配置写哪、会话存哪、插件从哪读、模型能看到哪」。
 * 散落在 boot / storage / plugins / electron 各处时，改一处极易漏另一处
 * （例如 resources/plugins 曾在 catalog 与 plugins-watch 各算一遍）。
 *
 * 边界：只做路径推导，不创建目录、不读文件；目录创建由使用方按需执行。
 * 目录归属只属于项目：这里没有「当前生效的工作目录」，那是每个项目自己的 path。
 */

import { join } from 'node:path'
import { app } from 'electron'

const userDataDir = app.getPath('userData')
const installDir = app.getAppPath()
const settingsDir = join(userDataDir, 'settings')
const skillsDir = join(userDataDir, 'skills')

export const APP_PATHS = {
  /** 应用安装目录；开发态为项目根。 */
  installDir,
  /** 用户数据根目录（应用私有，安装目录保持只读）。 */
  userDataDir,
  /** 配置目录：models / tools / plugins / system 等 JSON。 */
  settingsDir,
  /** 项目清单文件：一份 JSON 描述全部项目（一个项目 = 一个工作目录 + 显示名）。 */
  projectsFile: join(settingsDir, 'projects.json'),
  /** 会话日志根目录：每个会话一个子目录。 */
  sessionsDir: join(userDataDir, 'sessions'),
  /**
   * 会话暂存根目录：每个会话一个子目录，与 sessionsDir 分离。
   * 沙箱写根只授权这一个共享根（而非每会话独立授权），新会话不触发沙箱重建；
   * 因此这里只放临时产物，会话日志/配置不得落入此目录。
   */
  scratchDir: join(userDataDir, 'scratch'),
  /** 外置 skill 根目录：按归属分区存放（shared/ 与 agents/<agentId>/）。 */
  skillsDir,
  /** 外置 skill 的共享区：<skillsDir>/shared/<name>/SKILL.md，所有 agent 可见。 */
  sharedSkillsDir: join(skillsDir, 'shared'),
  /** 外置 skill 的 agent 私有区：<skillsDir>/agents/<agentId>/<name>/SKILL.md。 */
  agentSkillsDir: join(skillsDir, 'agents'),
  /** 应用运行日志目录：普通日志落盘位置（与会话事件日志区分开）。 */
  logsDir: join(userDataDir, 'logs'),
  /** 用户自行安装的外置插件目录。 */
  userPluginsDir: join(userDataDir, 'plugins'),
  /** 外部二进制缓存目录（ffmpeg / chrome headless 等）。首次使用时由 ensure_binary 下载解压，跨会话复用。 */
  binariesDir: join(userDataDir, 'binaries'),
  /** 随应用分发的示例插件目录；打包后位于 asar 内。 */
  bundledPluginsDir: join(installDir, 'resources', 'plugins'),
  /**
   * 默认项目目录：默认项目（「独立会话」）的固定目录，由应用托管、不可配置。
   * 需要别的目录就新建项目——目录只属于项目，不存在「全局工作目录」这一层。
   */
  defaultProjectDir: join(app.getPath('documents'), 'bologv'),
} as const

export type AppPaths = typeof APP_PATHS
