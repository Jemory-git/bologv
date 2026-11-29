import { http } from './fetch.ts'
import type {
  SkillCreateRequest,
  SkillDeleteResponse,
  SkillDetailResponse,
  SkillMutationResponse,
  SkillPutRequest,
  SkillsResponse,
} from '../../shared/contracts/dto.ts'

export function getSkills() {
  return http.get<SkillsResponse>('/api/skills')
}

export function getSkill(name: string) {
  return http.get<SkillDetailResponse>(`/api/skills/${encodeURIComponent(name)}`)
}

export function createSkill(body: SkillCreateRequest) {
  return http.post<SkillMutationResponse>('/api/skills', body)
}

export function updateSkill(name: string, body: SkillPutRequest) {
  return http.put<SkillMutationResponse>(`/api/skills/${encodeURIComponent(name)}`, body)
}

export function deleteSkill(name: string) {
  return http.delete<SkillDeleteResponse>(`/api/skills/${encodeURIComponent(name)}`)
}
