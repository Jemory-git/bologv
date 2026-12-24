<script setup lang="ts">
/**
 * 默认项目区块：固定展示默认项目下的会话。
 *
 * 与普通项目的差异源自「默认项目不可删除、不可重命名、始终展开」：
 * 因此没有展开箭头、没有「⋯」菜单；新建会话统一走顶部 NewSessionBar 的大按钮，
 * 这里也不再提供「＋」。区块占据侧边栏剩余高度，内容超出时内部滚动。
 */
import { computed } from 'vue'
import { DEFAULT_PROJECT_ID, DEFAULT_PROJECT_NAME } from '../../../shared/contracts/dto.ts'
import SessionList from './SessionList.vue'
import { sidebarSessions } from './sidebar-sessions.ts'
import { BRIDGE_SERVICE } from '@ui/plugins/core/electron-bridge.ts'
import { useService } from '@ui/composables/ctx-service.ts'
import { useProjectsStore } from '@ui/stores/projects.ts'
import type { BridgeService } from '@ui/plugins/core/electron-bridge.ts'

// states
const projects = useProjectsStore()
const bridge = useService<BridgeService>(BRIDGE_SERVICE)
const {
  activeSessionId, panelActive, sessionMenu, sessionMenuRunning, sessionEditingId,
  sessionsOf, selectSession, openSessionMenu, closeSessionMenu, openSessionDir,
  startRenameSession, renameSession, removeSession, cancelSessionRename,
} = sidebarSessions

// computed
const project = computed(() => projects.items.find((p) => p.id === DEFAULT_PROJECT_ID) ?? null)
const sessions = computed(() => sessionsOf(DEFAULT_PROJECT_ID))
</script>

<template>
  <section class="default-panel">
    <div class="panel-row">
      <span class="name">{{ project?.name ?? DEFAULT_PROJECT_NAME }}</span>
      <span v-if="sessions.length > 0" class="count">{{ sessions.length }}</span>
    </div>

    <div class="scroll">
      <SessionList :sessions="sessions" :active-session-id="activeSessionId" :panel-active="panelActive"
        :editing-id="sessionEditingId" :menu="sessionMenu" :menu-delete-disabled="sessionMenuRunning"
        @select="selectSession" @menu="openSessionMenu"
        @rename="renameSession" @cancel-rename="cancelSessionRename" @menu-close="closeSessionMenu"
        @menu-open-dir="() => openSessionDir(bridge)" @menu-start-rename="startRenameSession"
        @menu-delete="removeSession" />
    </div>
  </section>
</template>

<style scoped lang="scss">
.default-panel {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-height: 0;
  border-top: 0.1rem solid var(--line);

  .panel-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.8rem 1rem 0.5rem;

    .name {
      overflow: hidden;
      color: var(--dim);
      font-size: 1.1rem;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-overflow: ellipsis;
      text-transform: uppercase;
      white-space: nowrap;
    }

    .count {
      padding: 0 0.6rem;
      border-radius: 99.9rem;
      background: var(--panel-2);
      color: var(--dim);
      font: 1.1rem var(--mono);
      flex: none;
    }
  }

  .scroll {
    flex: 1;
    min-height: 0;
    padding: 0 0.6rem 1rem;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--line) transparent;
  }
}
</style>
