import { http } from './fetch.ts'
import type {
  SessionCreateResponse,
  SessionDeleteResponse,
  SessionEventsResponse,
  SessionReasoningResponse,
  SessionRenameResponse,
  SessionsListResponse,
} from '../../shared/contracts/dto.ts'

export function getSessions() {
  return http.get<SessionsListResponse>('/api/sessions')
}

export function createSession(agentId: string, projectId?: string) {
  const body: { agentId: string; projectId?: string } = { agentId }
  if (projectId !== undefined) body.projectId = projectId
  return http.post<SessionCreateResponse>('/api/sessions', body)
}

export function getSessionEvents(id: string) {
  return http.get<SessionEventsResponse>(`/api/sessions/${id}/events`)
}

/** 按事件 seq 读取思考全文；事件里只有摘要，展开时才请求。 */
export function getSessionReasoning(id: string, seq: number) {
  return http.get<SessionReasoningResponse>(`/api/sessions/${id}/reasoning?seq=${seq}`)
}

export function renameSession(id: string, title: string) {
  return http.patch<SessionRenameResponse>(`/api/sessions/${id}`, { title })
}

export function deleteSession(id: string) {
  return http.delete<SessionDeleteResponse>(`/api/sessions/${id}`)
}
