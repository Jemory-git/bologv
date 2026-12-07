/**
 * 会话 → 工作目录解析：工作目录是会话级的（绑定会话所属项目），不再是全局静态值。
 *
 * 单一来源：boot 的 getActiveWorkingDir（按活跃会话）与 chat 路由（按本轮 sessionId）
 * 都走这里，确保工具沙箱根、shell cwd 与 prompt 显示的工作目录三者一致。
 */

import type { SessionManager } from '@pkg/session'
import { getDefaultProject, getProject } from './storage/index.ts'
import type { Project } from './storage/projects.ts'

/**
 * 解析指定会话所属的项目（工作目录、项目名称同源）。
 *
 * 两类异常分别处理：
 *   - 会话 meta 损坏（缺 agentId / projectId）：getProjectId 抛错，交由上层按错误处理——
 *     没有 meta 就无法确定会话归属，继续跑没有意义。
 *   - 会话指向的项目不在 projects.json 里（跨文件数据不一致，如项目文件被外部改坏）：
 *     回退默认项目，保证至少有一个可用工作目录。
 */
export async function resolveSessionProject(
  sessionManager: SessionManager,
  sessionId: string,
): Promise<Project> {
  const projectId = await sessionManager.getProjectId(sessionId)
  return (await getProject(projectId)) ?? (await getDefaultProject())
}

/** 解析指定会话的工作目录（= 其所属项目的 path）。 */
export async function resolveWorkingDirForSession(
  sessionManager: SessionManager,
  sessionId: string,
): Promise<string> {
  return (await resolveSessionProject(sessionManager, sessionId)).path
}
