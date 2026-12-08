/**
 * 项目契约：项目是会话的上层聚合，一个项目 = 一个工作目录 + 一个显示名。
 *
 * 会话只记 projectId，名称 / 目录 / 是否默认都由项目域给出；
 * 本文件只有类型与常量，不碰文件系统——UI 也经 shared/contracts 直接取常量。
 */

/** 项目快照：一次读取给出完整事实，调用方不再二次查询。 */
export interface Project {
  id: string
  name: string
  /** 工作目录绝对路径；fs 沙箱根 + shell cwd + prompt 工作目录三者同源。 */
  dir: string
  createdAt: number
  /** 默认项目：系统托管的「独立会话」锚点，不可重命名、不可删除。 */
  isDefault: boolean
}

/** 默认项目 id：固定值，始终存在；未选项目就新建的会话归它。 */
export const DEFAULT_PROJECT_ID = 'default'

/** 默认项目显示名：与 id 一样属于内置定义（系统托管，不是用户数据）。 */
export const DEFAULT_PROJECT_NAME = '独立会话'

/** 项目管理服务的注册名。 */
export const PROJECT_SERVICE_NAME = 'projects'

/** 新建项目的输入。 */
export interface ProjectCreateInput {
  /** 显示名，去空白后必须非空。 */
  name: string
  /** 工作目录绝对路径，必须是已存在的目录。 */
  dir: string
}

/** 项目管理的配置：路径由组合根（boot）按应用布局给出，服务不自行推导。 */
export interface ProjectManagerConfig {
  /** 项目清单文件（projects.json）绝对路径。 */
  file: string
  /** 默认项目的固定目录；应用托管，启动时确保存在。 */
  defaultDir: string
}

/**
 * 项目管理服务：项目清单的唯一读写入口。
 *
 * 不变量：默认项目始终存在，且名称与目录与内置定义一致。
 * 所有访问走同一条串行队列——变更都是「读全量 → 改内存 → 写全量」，交叉执行会互相覆盖。
 */
export interface ProjectManager {
  /** 全部项目；默认项目由服务保证存在。 */
  list(): Promise<Project[]>
  /** 按 id 取项目；不存在返回 null（调用方决定回退还是报错）。 */
  get(id: string): Promise<Project | null>
  /** 默认项目；永远存在。 */
  default(): Promise<Project>
  /** 新建项目：名称非空、目录必须是已存在的绝对路径。 */
  create(input: ProjectCreateInput): Promise<Project>
  /** 重命名项目；默认项目不可重命名。 */
  rename(id: string, name: string): Promise<Project>
  /** 删除项目记录；默认项目不可删除。其下会话由调用方级联删除。 */
  remove(id: string): Promise<void>
}
