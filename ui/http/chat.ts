import { http } from './fetch.ts'
import type { ChatAbortResponse, ChatRequest, ChatResponse } from '../../shared/contracts/dto.ts'

export function chat(body: ChatRequest) {
  return http.post<ChatResponse>('/api/chat', body)
}

/** 授权暂停任务继续；不附带文本，也不会产生新的用户消息。 */
export function resumeChat(sessionId: string) {
  return http.post<ChatResponse>(`/api/chat/${sessionId}/resume`)
}

/** 请求取消本轮；后端在安全点收尾，pending 由 idle 快照解除，不在本地提前清。 */
export function abortChat(sessionId: string) {
  return http.post<ChatAbortResponse>(`/api/chat/${sessionId}/abort`)
}
