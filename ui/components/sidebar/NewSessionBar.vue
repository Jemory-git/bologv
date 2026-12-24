<script setup lang="ts">
  /**
   * 顶部会话工具区：全局「新建会话」按钮（搜索框暂时下线，见 SHOW_SEARCH）。
   *
   * 新建会话归入默认项目（不传 projectId，由后端回退默认项目）。
   * 搜索词写入共享状态，同时作用于下方「项目」与「默认项目」两个区块。
   */
  import { sidebarSessions } from './sidebar-sessions.ts'

  /** 搜索入口暂时下线，后续需要时置 true 即可恢复；过滤能力本身仍在共享状态里。 */
  const SHOW_SEARCH = false

  // states
  const { query, startSession } = sidebarSessions

  // methods
  /** 进入草稿态（首条消息发送时才真正创建会话），并回到会话页。 */
  function onCreate(): void {
    startSession()
  }
</script>

<template>
  <div class="new-session-bar">
    <button class="new-session" type="button" @click="onCreate">
      <span class="plus" aria-hidden="true">＋</span>
      新建会话
    </button>
    <input v-if="SHOW_SEARCH" v-model="query" class="search" type="search" placeholder="搜索会话"
      aria-label="搜索会话" />
  </div>
</template>

<style scoped lang="scss">
.new-session-bar {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 0.5rem;
  padding: 1rem 1rem 0.6rem;

  // 主入口：靠「位置 + 唯一的图标点缀」建立层级，不用大面积高亮填充，
  // 否则会和下方搜索框形成两块等重的实心方块，视觉上互相打架。
  .new-session {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    width: 100%;
    padding: 0.55rem 1rem;
    border: 0.1rem solid var(--line);
    border-radius: 0.7rem;
    background: transparent;
    color: var(--text);
    font-size: 1.2rem;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease;

    &:hover {
      border-color: var(--accent-line);
      background: var(--panel-2);
    }

    &:active {
      transform: scale(0.99);
    }

    .plus {
      color: var(--accent);
      font-size: 1.3rem;
      line-height: 1;
    }
  }

  .search {
    width: 100%;
    padding: 0.55rem 0.9rem;
    border: 0.1rem solid transparent;
    border-radius: 0.7rem;
    background: var(--panel-2);
    color: var(--text);
    font-size: 1.2rem;
    transition: border-color 0.15s ease;

    &::placeholder {
      color: var(--muted);
    }

    &:focus {
      outline: none;
      border-color: var(--accent-line);
    }

    &::-webkit-search-cancel-button {
      cursor: pointer;
    }
  }
}
</style>
