<script setup lang="ts">
/**
 * 自定义项目区：标题栏（标题 + 数量 + 新建项目）+ 可滚动的项目分组列表。
 *
 * 只渲染普通项目；默认项目由下方 DefaultPanel 独立成块，因此这里不再固定渲染它。
 * 高度受限（见样式 max-height），项目多时内部滚动，保证下方默认项目区始终留出空间。
 */
import { computed } from 'vue'
import { DEFAULT_PROJECT_ID } from '../../../shared/contracts/dto.ts'
import ProjectGroup from './ProjectGroup.vue'
import ProjectMenu from './ProjectMenu.vue'
import { sidebarSessions } from './sidebar-sessions.ts'
import { BRIDGE_SERVICE } from '@ui/plugins/core/electron-bridge.ts'
import { useProjectsStore } from '@ui/stores/projects.ts'
import { useService } from '@ui/composables/ctx-service.ts'

import type { BridgeService } from '@ui/plugins/core/electron-bridge.ts'

const emit = defineEmits<{
  (e: 'create-project'): void
}>()

// states
const projects = useProjectsStore()
const bridge = useService<BridgeService>(BRIDGE_SERVICE)
const {
  keyword, projectMenu, projectMenuRunning,
  closeProjectMenu, startRenameProject, removeProject,
} = sidebarSessions

// methods
/** 在系统文件管理器中打开当前菜单项目的目录；菜单关闭由 ProjectMenu 自身负责。 */
function openProjectDir(): void {
  const target = projectMenu.value
  if (target === null) return
  const dir = projects.items.find((item) => item.id === target.id)?.dir
  if (dir !== undefined) void bridge.openPath(dir)
}

// computed
const items = computed(() => projects.items.filter((p) => p.id !== DEFAULT_PROJECT_ID))
/** 空态只在非搜索态显示：搜索无结果时不该提示「还没有项目」。 */
const showEmptyHint = computed(() => items.value.length === 0 && keyword.value === '')
</script>

<template>
  <section class="project-panel">
    <header class="panel-header">
      <h2>项目</h2>
      <span class="count">{{ items.length }}</span>
      <span class="spacer" />
      <button class="create" type="button" title="新建项目" aria-label="新建项目" @click="emit('create-project')">
        ＋
      </button>
    </header>

    <p v-if="projects.error !== null" class="error">{{ projects.error }}</p>

    <div class="scroll">
      <ProjectGroup v-for="project in items" :key="project.id" :project="project" />
      <p v-if="showEmptyHint" class="hint">暂无项目</p>
    </div>

    <ProjectMenu v-if="projectMenu !== null" :x="projectMenu.x" :y="projectMenu.y"
      :delete-disabled="projectMenuRunning" @open-dir="openProjectDir"
      @rename="startRenameProject" @delete="removeProject" @close="closeProjectMenu" />
  </section>
</template>

<style scoped lang="scss">
.project-panel {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  max-height: 38%;
  min-height: 0;

  .panel-header {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.8rem 1rem 0.5rem;

    h2 {
      margin: 0;
      color: var(--dim);
      font-size: 1.1rem;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .count {
      padding: 0 0.6rem;
      border-radius: 99.9rem;
      background: var(--panel-2);
      color: var(--dim);
      font: 1.1rem var(--mono);
    }

    .spacer {
      flex: 1;
    }

    .create {
      display: grid;
      place-items: center;
      width: 2.2rem;
      height: 2.2rem;
      padding: 0;
      flex: none;
      border: 0;
      border-radius: 0.5rem;
      background: transparent;
      color: var(--muted);
      font-size: 1.5rem;
      line-height: 1;
      cursor: pointer;
      transition: background 0.12s ease, color 0.12s ease;

      &:hover {
        background: var(--panel-2);
        color: var(--accent);
      }
    }
  }

  .scroll {
    flex: 1;
    min-height: 0;
    padding: 0 0.6rem 0.6rem;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--line) transparent;
  }

  .hint {
    margin: 0.8rem 0.6rem;
    color: var(--dim);
    font-size: 1.1rem;
    text-align: center;
  }

  .error {
    margin: 0.6rem 1rem;
    padding: 0.6rem 0.8rem;
    border: 0.1rem solid var(--fail);
    border-radius: 0.6rem;
    color: var(--fail);
    font-size: 1.1rem;
  }
}
</style>
