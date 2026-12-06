import { http } from './fetch.ts'
import type { AgentsResponse } from '../../shared/contracts/dto.ts'

export function getAgents() {
  return http.get<AgentsResponse>('/api/agents')
}
