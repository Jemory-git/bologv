<script setup lang="ts">
/**
 * 空会话引导：先选 agent，再给出可直接点击发送的示例。
 *
 * 只在草稿态可见（尚无消息）；选择写入 chat.draftAgentId，首条消息发送时随会话创建。
 */
import { computed } from 'vue'
import { useAgentsStore } from '@ui/stores/agents.ts'
import { useChatStore } from '@ui/stores/chat.ts'

const emit = defineEmits<{ suggest: [text: string] }>()

//states
const agents = useAgentsStore()
const chat = useChatStore()
const suggestions = ['现在几点了', '你好', '你能做什么？'] as const

//computed
const selectedId = computed(() => chat.draftAgentId ?? agents.defaultAgent?.id ?? null)

//methods
function selectAgent(id: string): void {
  chat.setDraftAgent(id)
}

function loopLabel(kind: string): string {
  return kind === 'react' ? 'ReAct' : 'plan-execute'
}
</script>

<template>
  <div class="chat-empty">
    <span class="mark" aria-hidden="true">d</span>
    <h2>开始一段对话</h2>

    <div v-if="agents.items.length > 0" class="agents" role="radiogroup" aria-label="选择 agent">
      <button v-for="agent in agents.items" :key="agent.id" type="button" class="agent"
        :class="{ selected: agent.id === selectedId }" role="radio" :aria-checked="agent.id === selectedId"
        @click="selectAgent(agent.id)">
        <span class="agent-name">{{ agent.name }}</span>
        <span class="agent-meta">
          {{ loopLabel(agent.loopKind) }}
          <template v-if="agent.id === agents.defaultAgent?.id"> · 默认</template>
        </span>
      </button>
    </div>

    <div class="suggestions">
      <button v-for="suggestion in suggestions" :key="suggestion" type="button" @click="emit('suggest', suggestion)">
        {{ suggestion }}
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.chat-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.8rem;
  margin: auto;
  padding: 4rem 2rem;
  text-align: center;
}

.mark {
  display: grid;
  place-items: center;
  width: 3.6rem;
  height: 3.6rem;
  border-radius: 1.2rem;
  background: var(--accent);
  color: #08111d;
  font: 700 1.6rem var(--mono);
}

h2 {
  margin: 0.4rem 0 0;
  font-size: 1.6rem;
  font-weight: 600;
}

.agents {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.6rem;
  margin-top: 1rem;
}

.agent {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.2rem;
  min-width: 12rem;
  padding: 0.8rem 1.2rem;
  border: 0.1rem solid var(--line);
  border-radius: 0.8rem;
  background: var(--panel);
  color: var(--text);
  text-align: left;
  cursor: pointer;

  &:hover {
    border-color: var(--accent-line);
  }

  &.selected {
    border-color: var(--accent-line);
    background: var(--accent-soft);
  }
}

.agent-name {
  font-size: 1.3rem;
  font-weight: 600;
}

.agent-meta {
  color: var(--muted);
  font: 1.1rem var(--mono);
}

.suggestions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.6rem;
  margin-top: 0.6rem;
}

.suggestions button {
  padding: 0.6rem 1rem;
  border: 0.1rem solid var(--line);
  border-radius: 99.9rem;
  background: var(--panel);
  color: var(--text);
  font-size: 1.2rem;
}

.suggestions button:hover {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
</style>
