import { http } from './fetch.ts'
import type { SkillsResponse } from '../../shared/contracts/dto.ts'

export function getSkills() {
  return http.get<SkillsResponse>('/api/skills')
}
