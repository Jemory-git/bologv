import { http } from './fetch.ts'
import type {
  ProjectCreateResponse,
  ProjectDeleteResponse,
  ProjectRenameResponse,
  ProjectsListResponse,
} from '../../shared/contracts/dto.ts'

export function getProjects() {
  return http.get<ProjectsListResponse>('/api/projects')
}

export function createProject(name: string, path: string) {
  return http.post<ProjectCreateResponse>('/api/projects', { name, path })
}

export function renameProject(id: string, name: string) {
  return http.patch<ProjectRenameResponse>(`/api/projects/${id}`, { name })
}

export function deleteProject(id: string) {
  return http.delete<ProjectDeleteResponse>(`/api/projects/${id}`)
}
