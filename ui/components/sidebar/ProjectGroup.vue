<script setup lang="ts">
  /**
   * 普通项目分组：项目行（展开箭头 + 名称/重命名 + 计数 + 新建会话 + 操作菜单）+ 其下会话。
   *
   * 直接读写 sidebarSessions 的共享状态——侧边栏只有一个实例，
   * 菜单与重命名的跨项目互斥由那份状态统一保证，无需从上层逐项透传。
   * 默认项目不归这里：它由 DefaultPanel 独立成块（无新建按钮、无菜单、始终展开）。
   */
  import { computed, nextTick, ref, watch } from 'vue'
  import IconMore from '~icons/icon-park-outline/more'
  import SessionList from './SessionList.vue'
  import { sidebarSessions } from './sidebar-sessions.ts'
  import { BRIDGE_SERVICE } from '@ui/plugins/core/electron-bridge.ts'
  import { useService } from '@ui/composables/ctx-service.ts'
  import type { BridgeService } from '@ui/plugins/core/electron-bridge.ts'
  import type { ProjectInfo } from '../../../shared/contracts/dto.ts'

  const props = defineProps<{ project: ProjectInfo }>()

  // states
  const bridge = useService<BridgeService>(BRIDGE_SERVICE)
  const {
    activeSessionId, panelActive, sessionMenu, sessionMenuRunning, sessionEditingId, projectEditingId,
    isExpanded, toggle, sessionsOf, selectSession, startSession,
    openSessionMenu, closeSessionMenu, openSessionDir, startRenameSession, renameSession, removeSession,
    cancelSessionRename, openProjectMenu, commitRenameProject, cancelRenameProject,
  } = sidebarSessions

  /** 项目重命名的草稿；防止 Enter / Esc 与 blur 重复提交。 */
  const draft = ref('')
  const inputRef = ref<HTMLInputElement | null>(null)
  let finished = false

  // computed
  const expanded = computed(() => isExpanded(props.project.id))
  const sessions = computed(() => sessionsOf(props.project.id))
  const editing = computed(() => projectEditingId.value === props.project.id)

  // methods
  function onRowClick(): void {
    if (editing.value) return
    toggle(props.project.id)
  }

  function onCreateSession(event: MouseEvent): void {
    event.stopPropagation()
    startSession(props.project.id)
  }

  function onOpenProjectMenu(event: MouseEvent): void {
    event.stopPropagation()
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    openProjectMenu(props.project.id, rect.right - 160, rect.bottom + 4)
  }

  function commitProjectRename(): void {
    if (finished) return
    finished = true
    const name = draft.value.trim()
    if (name === '' || name === props.project.name) cancelRenameProject()
    else void commitRenameProject(name)
  }

  function cancelProjectRename(): void {
    if (finished) return
    finished = true
    cancelRenameProject()
  }

  // hooks
  watch(
    editing,
    async (value) => {
      if (!value) return
      finished = false
      draft.value = props.project.name
      await nextTick()
      inputRef.value?.focus()
      inputRef.value?.select()
    },
    { immediate: true },
  )
</script>

<template>
  <section class="project-group">
    <div class="project-row" role="button" tabindex="0" @click="onRowClick" @keydown.enter.prevent="onRowClick"
      @keydown.space.prevent="onRowClick">
      <span class="caret" aria-hidden="true">{{ expanded ? '▾' : '▸' }}</span>

      <input v-if="editing" ref="inputRef" v-model="draft" class="name-input" type="text" maxlength="40"
        @keydown.enter.prevent="commitProjectRename" @keydown.esc.prevent="cancelProjectRename"
        @blur="commitProjectRename" @click.stop />
      <span v-else class="name">{{ project.name }}</span>

      <span v-if="sessions.length > 0" class="count">{{ sessions.length }}</span>
      <span class="spacer" />

      <div class="actions">
        <button class="action add" type="button" title="在本项目新建会话" aria-label="在本项目新建会话"
          @click="onCreateSession">
          <span aria-hidden="true">＋</span>
        </button>
        <button class="action" type="button" data-project-menu-trigger aria-label="项目操作" aria-haspopup="menu"
          @click="onOpenProjectMenu">
          <IconMore />
        </button>
      </div>
    </div>

    <SessionList v-if="expanded" :sessions="sessions" :active-session-id="activeSessionId" :panel-active="panelActive"
      :editing-id="sessionEditingId" :menu="sessionMenu" :menu-delete-disabled="sessionMenuRunning"
      @select="selectSession" @menu="openSessionMenu"
      @rename="renameSession" @cancel-rename="cancelSessionRename" @menu-close="closeSessionMenu"
      @menu-open-dir="() => openSessionDir(bridge)" @menu-start-rename="startRenameSession"
      @menu-delete="removeSession" />
  </section>
</template>

<style scoped lang="scss">
.project-group {
  display: flex;
  flex-direction: column;

  .project-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    padding: 0.5rem 0.6rem;
    border-radius: 0.6rem;
    color: var(--text);
    cursor: pointer;

    &:hover {
      background: var(--panel-2);
    }

    .caret {
      width: 1.4rem;
      flex: none;
      color: var(--muted);
      font-size: 1.1rem;
      text-align: center;
    }

    .name {
      overflow: hidden;
      font-size: 1.25rem;
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .name-input {
      min-width: 0;
      flex: 1;
      padding: 0.1rem 0.4rem;
      border: 0.1rem solid var(--accent-line);
      border-radius: 0.4rem;
      background: var(--panel-2);
      color: var(--text);
      font-size: 1.25rem;
      font-weight: 600;

      &:focus {
        outline: none;
      }
    }

    .count {
      padding: 0 0.5rem;
      border-radius: 99.9rem;
      background: var(--panel-2);
      color: var(--muted);
      font: 1rem var(--mono);
      flex: none;
    }

    .spacer {
      flex: 1;
    }

    .actions {
      display: flex;
      align-items: center;
      gap: 0.2rem;
      opacity: 0;
      transition: opacity 0.12s ease;
    }

    &:hover .actions,
    &:focus-within .actions {
      opacity: 1;
    }

    .action {
      display: grid;
      place-items: center;
      width: 2.2rem;
      height: 2.2rem;
      padding: 0;
      border: 0;
      border-radius: 0.5rem;
      background: transparent;
      color: var(--muted);
      cursor: pointer;

      &:hover {
        background: var(--panel);
        color: var(--text);
      }

      &.add {
        font-size: 1.5rem;
        line-height: 1;
      }
    }
  }

  :deep(.session-list) {
    margin: 0.1rem 0 0.4rem 1.4rem;
  }
}
</style>
