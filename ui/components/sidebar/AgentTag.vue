<script setup lang="ts">
/**
 * 会话标签：显示会话绑定的 agent 名称，用于列表快速识别。
 */
import { useAgentsStore } from '@ui/stores/agents.ts'

const props = defineProps<{ agentId: string }>()

const agents = useAgentsStore()
</script>

<template>
  <span class="agent-tag" :title="props.agentId">{{ agents.nameOf(props.agentId) }}</span>
</template>

<style scoped lang="scss">
.agent-tag {
  max-width: 9rem;
  padding: 0.1rem 0;
  border-radius: 0.4rem;
  overflow: hidden;
  color: var(--muted);
  font: 1rem var(--mono);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
