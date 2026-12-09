import { http } from './fetch.ts'
import type { ChatRequest, ChatResponse } from '../../shared/contracts/dto.ts'

export function chat(body: ChatRequest) {
  return http.post<ChatResponse>('/api/chat', body)
}

/** 请求取消本轮；后端在安全点收尾，pending 由 idle 快照解除，不在本地提前清。 */
export function abortChat(sessionId: string) {
  return http.post<ChatResponse>(`/api/chat/${sessionId}/abort`)
}
