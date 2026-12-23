<script setup lang="ts">
/**
 * 用户消息：靠右气泡，可携带参考文件。
 * 助手姓名不在这里出现，由 AssistantTurn 每轮统一渲染一次。
 */
import { computed } from 'vue'
import { referenceLabels } from '@pkg/session/references.ts'
import ReferenceCard from '../../reference/ReferenceCard.vue'
import type { ReferenceMeta } from '@pkg/session/references.ts'

//states
const props = defineProps<{ text: string; references?: ReferenceMeta[] }>()

/** 与投影时模型看到的「图片 1」一一对应。 */
const labels = computed(() => referenceLabels(props.references ?? []))
</script>

<template>
  <div class="user-message">
    <div class="bubble">
      <p v-if="text !== ''">{{ text }}</p>
      <div v-if="references !== undefined && references.length > 0" class="refs">
        <ReferenceCard v-for="(reference, index) in references" :key="reference.path" :reference="reference"
          :label="labels[index] ?? ''" />
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.user-message {
  align-self: flex-end;
  max-width: min(86%, 100rem);
}

.bubble {
  min-width: 0;
  padding: 0.8rem 1.2rem;
  border: 0.1rem solid var(--accent-line);
  border-radius: 1rem;
  background: var(--accent-soft);
}

p {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text);
}

.refs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  margin-top: 0.8rem;
}
</style>
