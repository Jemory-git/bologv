<script setup lang="ts">
/**
 * Agent 目录弹窗：展示全部 agent，可一键以某个 agent 新建对话。
 *
 * 只读展示 + 一个入口动作；创建逻辑复用 chat store 的草稿态。
 */
import { useAgentsStore } from '@ui/stores/agents.ts'
import { useChatStore } from '@ui/stores/chat.ts'

const emit = defineEmits<{ start: [] }>()

//states
const agents = useAgentsStore()
const chat = useChatStore()

//methods
function startWith(id: string): void {
  chat.startNew()
  chat.setDraftAgent(id)
  emit('start')
}

function loopLabel(kind: string): string {
  return kind === 'react' ? 'ReAct' : 'plan-execute'
}
</script>

<template>
  <div class="agents-modal">
    <p v-if="agents.error !== null" class="hint error">{{ agents.error }}</p>
    <p v-else-if="agents.items.length === 0" class="hint">
      {{ agents.loading ? '加载中…' : '暂无可用 agent' }}
    </p>

    <ul v-else class="agent-list">
      <li v-for="agent in agents.items" :key="agent.id" class="agent-row">
        <span class="initial" aria-hidden="true">{{ agent.name.slice(0, 1) }}</span>
        <div class="info">
          <div class="line">
            <span class="name">{{ agent.name }}</span>
            <span class="loop">{{ loopLabel(agent.loopKind) }}</span>
            <span v-if="agent.id === agents.defaultAgent?.id" class="default">默认</span>
          </div>
          <p class="desc">{{ agent.description }}</p>
        </div>
        <button type="button" class="use" @click="startWith(agent.id)">用它新建对话</button>
      </li>
    </ul>
  </div>
</template>

<style scoped lang="scss">
.agents-modal {
  padding: 0.4rem 1.6rem 1.6rem;
  overflow-y: auto;
}

.hint {
  margin: 2rem 0;
  color: var(--muted);
  font-size: 1.3rem;
  text-align: center;

  &.error {
    color: var(--danger, #e5484d);
  }
}

.agent-list {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.agent-row {
  display: flex;
  align-items: center;
  gap: 1.2rem;
  padding: 1.2rem 1.4rem;
  border: 0.1rem solid var(--line);
  border-radius: 0.9rem;
  background: var(--panel);
}

.initial {
  display: grid;
  place-items: center;
  width: 3.4rem;
  height: 3.4rem;
  flex: none;
  border-radius: 0.8rem;
  background: var(--accent);
  color: #08111d;
  font: 700 1.5rem var(--mono);
}

.info {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 0;
}

.line {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}

.name {
  font-size: 1.4rem;
  font-weight: 600;
}

.loop,
.default {
  padding: 0.1rem 0.5rem;
  border-radius: 0.4rem;
  background: var(--panel-2);
  color: var(--muted);
  font: 1rem var(--mono);
}

.default {
  color: var(--accent);
}

.desc {
  margin: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 1.2rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.use {
  flex: none;
  padding: 0.6rem 1rem;
  border: 0.1rem solid var(--line);
  border-radius: 0.6rem;
  background: transparent;
  color: var(--text);
  font-size: 1.2rem;
  cursor: pointer;

  &:hover {
    border-color: var(--accent-line);
    background: var(--accent-soft);
  }
}
</style>
