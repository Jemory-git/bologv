<script setup lang="ts">
/**
 * 组合根：组装布局与模态窗，并触发会话恢复。
 *
 * 会话恢复（事件缓冲 + 历史列表 + 初始会话选中）收敛在 useSessionRestore；
 * 会话数据与动作都在 sessions store（侧栏自洽，不经过 App），
 * 这里仅保留两个刷新触发点：会话切换、一轮对话结束。
 */
import { onMounted, ref, watch } from 'vue'
import { useAgentsStore } from '@ui/stores/agents.ts'
import { useConversationStore } from '@ui/stores/conversation.ts'
import { useDrilldownStore } from '@ui/stores/drilldown.ts'
import { useModelsStore } from '@ui/stores/models.ts'
import { useProjectsStore } from '@ui/stores/projects.ts'
import { useSessionsStore } from '@ui/stores/sessions.ts'
import { useToolsStore } from '@ui/stores/tools.ts'
import { useSessionRestore } from '@ui/composables/session-restore.ts'

import AppShell from './components/layout/AppShell.vue'
import Sidebar from './components/layout/Sidebar.vue'
import StatusBar from './components/layout/StatusBar.vue'
import StorageAlert from './components/layout/StorageAlert.vue'
import TitleBar from './components/layout/TitleBar.vue'
import Modal from './components/modal/Modal.vue'
import AgentsModal from './views/modals/AgentsModal.vue'
import Main from './views/Main.vue'
import ModelModal from './views/modals/ModelModal.vue'
import ModelPreferencesModal from './views/modals/ModelPreferencesModal.vue'
import SkillsModal from './views/modals/SkillsModal.vue'
import SandboxModal from './views/modals/SandboxModal.vue'
import ToolsModal from './views/modals/ToolsModal.vue'
import ProjectModal from './views/modals/ProjectModal.vue'
import ChildSessionDrilldown from './views/modals/ChildSessionDrilldown.vue'

//states
const agents = useAgentsStore()
const conversation = useConversationStore()
const drilldown = useDrilldownStore()
const models = useModelsStore()
const projects = useProjectsStore()
const sessions = useSessionsStore()
const tools = useToolsStore()

type ModalKind =
  | 'model'
  | 'model-preferences'
  | 'agents'
  | 'tools'
  | 'skills'
  | 'sandbox'
  | 'project'
  | null
const activeModal = ref<ModalKind>(null)

//methods
/** 新建项目后：把尚未发送的草稿会话锚定到它，再关闭弹窗（已打开的会话不受影响）。 */
function onProjectCreated(projectId: string): void {
  conversation.anchorDraftProject(projectId)
  activeModal.value = null
}

//hooks
useSessionRestore()

onMounted(() => {
  void agents.load()
  void models.load()
  void projects.load()
  // 对话区展示工具名依赖 catalog 里的 uiName；配置页会再拉一次 settings。
  void tools.loadCatalog()
})
// 新会话创建（草稿态 → 真实 id）后补进列表；
// 已存在的会话切换不重复拉取，列表的活跃时间由对话请求结束时的刷新维护。
watch(
  () => conversation.currentSessionId,
  (id) => {
    if (id !== null && !sessions.items.some((item) => item.id === id)) void sessions.load()
  },
)
watch(
  () => conversation.hasRequesting,
  (requesting) => {
    if (!requesting) void sessions.load()
  },
)
</script>

<template>
  <AppShell>
    <template #titlebar>
      <TitleBar :model="models.selectedModelLabel ?? '未配置模型'" />
    </template>
    <template #sidebar>
      <Sidebar @open-model="activeModal = 'model'" @open-model-preferences="activeModal = 'model-preferences'"
        @open-agents="activeModal = 'agents'" @open-tools="activeModal = 'tools'" @open-skills="activeModal = 'skills'"
        @open-sandbox="activeModal = 'sandbox'" @create-project="activeModal = 'project'" />
    </template>
    <Main />
    <template #statusbar>
      <StorageAlert />
      <StatusBar />
    </template>
  </AppShell>

  <Modal v-if="activeModal === 'model'" title="配置模型" width="92rem" height="68rem" @close="activeModal = null">
    <ModelModal />
  </Modal>

  <Modal v-if="activeModal === 'model-preferences'" title="模型偏好" width="84rem" height="62rem"
    @close="activeModal = null">
    <ModelPreferencesModal />
  </Modal>

  <Modal v-if="activeModal === 'agents'" title="全部 Agents" width="72rem" @close="activeModal = null">
    <AgentsModal @start="activeModal = null" />
  </Modal>

  <Modal v-if="activeModal === 'tools'" title="配置工具" width="92rem" height="68rem" @close="activeModal = null">
    <ToolsModal />
  </Modal>

  <Modal v-if="activeModal === 'skills'" title="skill" width="100rem" height="80rem" @close="activeModal = null">
    <SkillsModal />
  </Modal>

  <Modal v-if="activeModal === 'sandbox'" title="沙箱与审批" width="64rem" @close="activeModal = null">
    <SandboxModal />
  </Modal>

  <Modal v-if="activeModal === 'project'" title="新建项目" @close="activeModal = null">
    <ProjectModal @close="activeModal = null" @created="onProjectCreated" />
  </Modal>

  <!-- dispatch 子会话下钻：只读模态，目标由工具卡写入 drilldown store。 -->
  <Modal v-if="drilldown.sessionId !== null" title="执行器运行过程" width="92rem" height="68rem"
    @close="drilldown.close()">
    <ChildSessionDrilldown :session-id="drilldown.sessionId" />
  </Modal>
</template>
