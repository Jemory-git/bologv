<script setup lang="ts">
/**
 * 一组会话的渲染：会话项 + 空态 + 操作菜单。
 *
 * 纯展示组件：状态由父传入、用户意图通过事件上抛。
 * ProjectGroup（普通项目）与 DefaultPanel（默认项目）共用它，
 * 使两侧只有「项目行」不同，会话列表部分不会各自漂移。
 */
import { computed } from 'vue'
import SessionItem from './SessionItem.vue'
import SessionMenu from './SessionMenu.vue'
import type { SessionSummary } from '@ui/types/view-model.ts'
import type { MenuAnchor } from './sidebar-sessions.ts'

const props = defineProps<{
  sessions: SessionSummary[]
  activeSessionId: string | null
  /** 插件面板激活时会话不高亮。 */
  panelActive: boolean
  editingId: string | null
  menu: MenuAnchor | null
  /** 菜单目标会话是否运行中：运行中禁止删除（与后端 409 一致）。 */
  menuDeleteDisabled: boolean
}>()

const emit = defineEmits<{
  (e: 'select', id: string): void
  (e: 'menu', id: string, x: number, y: number): void
  (e: 'rename', id: string, title: string): void
  (e: 'cancel-rename'): void
  (e: 'menu-close'): void
  (e: 'menu-open-dir'): void
  (e: 'menu-start-rename'): void
  (e: 'menu-delete'): void
}>()

// computed
/** 仅当菜单目标属于本组会话时才渲染，避免菜单出现在错误的分组里。 */
const activeMenu = computed(() => {
  if (props.menu === null) return null
  return props.sessions.some((s) => s.id === props.menu!.id) ? props.menu : null
})
</script>

<template>
  <div class="session-list" role="list">
    <SessionItem v-for="session in sessions" :key="session.id" :session="session"
      :active="!panelActive && session.id === activeSessionId" :editing="editingId === session.id"
      :menu-open="menu !== null && menu.id === session.id" @select="(id) => emit('select', id)"
      @click-more="(id, x, y) => emit('menu', id, x, y)" @rename="(id, title) => emit('rename', id, title)"
      @cancel-rename="emit('cancel-rename')" />
    <p v-if="sessions.length === 0" class="empty">暂无会话</p>
    <SessionMenu v-if="activeMenu !== null" :x="activeMenu.x" :y="activeMenu.y"
      :delete-disabled="menuDeleteDisabled" @open-dir="emit('menu-open-dir')"
      @rename="emit('menu-start-rename')" @delete="emit('menu-delete')" @close="emit('menu-close')" />
  </div>
</template>

<style scoped lang="scss">
.session-list {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;

  .empty {
    margin: 0.4rem 0.6rem;
    color: var(--dim);
    font-size: 1.1rem;
    text-align: center;
  }
}
</style>
