<script setup lang="ts">
/**
 * 空会话引导：尚无消息时的落地页，也是「这条会话将在哪运行」的唯一提示点。
 *
 * 三块信息自上而下：当前项目（其目录同时是工具沙箱根与 shell cwd）、
 * agent 选择（写入 chat.draftAgentId，首条消息发送时随会话创建）、可直接点击发送的示例。
 * 会话一有消息就不再渲染，所以项目信息不必常驻在输入区。
 */
import { computed } from 'vue'
import { useAgentsStore } from '@ui/stores/agents.ts'
import { useChatStore } from '@ui/stores/chat.ts'
import { useActiveProject } from '@ui/composables/useActiveProject.ts'

const emit = defineEmits<{ suggest: [text: string] }>()

//states
const agents = useAgentsStore()
const chat = useChatStore()
const { projectName, projectPath, isDefaultProject } = useActiveProject()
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

    <div v-if="!isDefaultProject" class="project" :title="projectPath">
      <span class="project-label">当前项目</span>
      <span class="project-name">{{ projectName }}</span>
      <span v-if="projectPath !== ''" class="project-path">{{ projectPath }}</span>
    </div>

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

/* 项目行：标签 + 名称 + 路径。路径可能很长，独占一行后省略，不撑破布局。 */
.project {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: center;
  gap: 0.6rem;
  max-width: 52rem;
  margin-top: 0.6rem;
  font-size: 1.1rem;
}

.project-label {
  padding: 0.15rem 0.6rem;
  border: 0.1rem solid var(--line);
  border-radius: 99.9rem;
  color: var(--dim);
}

.project-name {
  color: var(--text);
}

.project-path {
  min-width: 0;
  overflow: hidden;
  color: var(--dim);
  font-family: var(--mono);
  text-overflow: ellipsis;
  white-space: nowrap;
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
