<script setup lang="ts">
import { useActiveProject } from '@ui/composables/useActiveProject.ts'

//states
const { projectName, projectPath } = useActiveProject()
</script>

<template>
  <span class="item" :title="projectPath === '' ? projectName : `${projectName}：${projectPath}`">
    {{ projectPath === '' ? projectName : projectPath }}
  </span>
</template>

<style scoped>
.item {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
