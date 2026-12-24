<script setup lang="ts">
import { useActiveProject } from '@ui/composables/use-active-project.ts'

//states
const { projectName, projectDir } = useActiveProject()
</script>

<template>
  <span class="item" :title="projectDir === '' ? projectName : `${projectName}：${projectDir}`">
    {{ projectDir === '' ? projectName : projectDir }}
  </span>
</template>

<style scoped>
.item {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
