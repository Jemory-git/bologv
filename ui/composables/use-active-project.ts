/**
 * 当前会话所属项目：会话 → projectId → 项目（名称 / 目录 / 是否为默认项目）。
 *
 * 归属推导只在这里做一次——空态页与状态栏都消费它，避免各处各写一遍。
 * 草稿态看 conversation.draftProjectId（新建项目会重新锚定），已有会话看它自己的 meta 归属。
 */
import { computed } from 'vue'
import { useConversationStore } from '@ui/stores/conversation.ts'
import { useProjectsStore } from '@ui/stores/projects.ts'
import { useSessionsStore } from '@ui/stores/sessions.ts'
import { DEFAULT_PROJECT_ID, DEFAULT_PROJECT_NAME } from '../../shared/contracts/dto.ts'

export function useActiveProject() {
  const conversation = useConversationStore()
  const projects = useProjectsStore()
  const sessions = useSessionsStore()

  // computed
  const projectId = computed(() => {
    const sessionId = conversation.currentSessionId
    if (sessionId === null) return conversation.draftProjectId ?? DEFAULT_PROJECT_ID
    return sessions.items.find((item) => item.id === sessionId)?.projectId ?? DEFAULT_PROJECT_ID
  })
  const project = computed(() => projects.items.find((item) => item.id === projectId.value) ?? null)
  const projectName = computed(() => project.value?.name ?? DEFAULT_PROJECT_NAME)
  /** 目录同时是 fs 沙箱根、shell cwd 与 prompt 工作目录。 */
  const projectDir = computed(() => project.value?.dir ?? '')
  /** 默认项目即「独立会话」，没有可强调的项目身份。 */
  const isDefaultProject = computed(() => projectId.value === DEFAULT_PROJECT_ID)

  return { projectId, projectName, projectDir, isDefaultProject }
}
