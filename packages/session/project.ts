/**
 * 会话 → 项目：把「会话所属项目」收敛成一个解析服务。
 *
 * 会话 meta 只记 projectId，项目事实归 @pkg/projects；本服务把两者接起来，
 * 使「活跃会话 → 工作目录」有唯一归属，调用方（工具沙箱、chat 路由）不再各自拼装。
 */

import type { PluginObject } from '@pkg/cordis'
import { PROJECT_SERVICE_NAME, type Project, type ProjectManager } from '@pkg/projects'
import { SESSION_MANAGER_SERVICE_NAME, type SessionManager } from './types.ts'

export interface SessionProjectService {
  /** 当前活跃会话的项目；无活跃会话时回退默认项目。 */
  currentProject(): Promise<Project>
  /** 指定会话的项目；meta 缺失或损坏直接抛错。 */
  projectOf(sessionId: string): Promise<Project>
}

export const SESSION_PROJECT_SERVICE_NAME = 'sessionProject'

export const sessionProjectPlugin: PluginObject = {
  name: 'session-project',
  inject: [SESSION_MANAGER_SERVICE_NAME, PROJECT_SERVICE_NAME],
  apply(ctx) {
    const sessionManager = ctx.require<SessionManager>(SESSION_MANAGER_SERVICE_NAME)
    const projects = ctx.require<ProjectManager>(PROJECT_SERVICE_NAME)

    // 项目不存在时回退默认：会话 meta 指向的项目可能已被删除（跨文件数据不一致）。
    const projectOf = async (sessionId: string): Promise<Project> => {
      const projectId = await sessionManager.getProjectId(sessionId)
      return (await projects.get(projectId)) ?? projects.default()
    }

    ctx.provide<SessionProjectService>(SESSION_PROJECT_SERVICE_NAME, {
      // 只读一次 activeId：避免读到时活跃会话已切换，却按新会话重新取项目的错配。
      currentProject: async () => {
        const activeId = sessionManager.getActiveId()
        return activeId === null ? projects.default() : projectOf(activeId)
      },
      projectOf,
    })
  },
}
