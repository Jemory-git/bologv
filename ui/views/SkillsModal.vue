<script setup lang="ts">
/**
 * 技能列表：只读展示 agent 随包发布的技能。
 *
 * 技能在 packages/agents/assistant/skills/ 下新增，用户侧没有增删入口，
 * 因此只做卡片陈列，不做选择态与操作按钮。
 */
import { onMounted, ref } from 'vue'
import { getSkills } from '@ui/http'
import type { SkillMeta } from '@pkg/tools'

//states
const skills = ref<readonly SkillMeta[]>([])
const loading = ref(true)
const error = ref<string | null>(null)

//methods
async function load(): Promise<void> {
  const [err, body] = await getSkills()
  loading.value = false
  if (err || body.code !== 0) {
    error.value = `加载技能失败：${body.msg || err?.message}`
    return
  }
  skills.value = body.data?.skills ?? []
}

//hooks
onMounted(() => {
  void load()
})
</script>

<template>
  <div class="skills-modal">
    <p v-if="loading" class="hint">加载中…</p>
    <p v-else-if="error !== null" class="error">{{ error }}</p>
    <ul v-else-if="skills.length > 0" class="skill-grid">
      <li v-for="skill in skills" :key="skill.name" class="skill-card">
        <header class="skill-head">
          <span class="skill-title">{{ skill.uiName }}</span>
          <span class="skill-name" :title="skill.name">{{ skill.name }}</span>
        </header>
        <p class="skill-desc">{{ skill.description }}</p>
      </li>
    </ul>
    <p v-else class="hint">暂无可用的技能</p>
  </div>
</template>

<style scoped lang="scss">
.skills-modal {
  height: 100%;
  overflow-y: auto;

  // 卡片网格：列数随窗宽自适应，窄窗口自动降到单列。
  .skill-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(26rem, 1fr));
    gap: 1.2rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .skill-card {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    padding: 1.4rem 1.6rem;
    border: 0.1rem solid var(--line);
    border-radius: 1rem;
    background: var(--panel);
    transition: border-color 120ms ease;

    &:hover {
      border-color: var(--accent-line);
    }

    // 标题是展示名，技能名是模型引用的标识（kebab-case），降为副标题。
    .skill-head {
      display: flex;
      align-items: baseline;
      gap: 0.8rem;

      .skill-title {
        font-size: 1.4rem;
        font-weight: 600;
        color: var(--text);
      }

      .skill-name {
        font: 1.1rem var(--mono);
        color: var(--muted);
      }
    }

    .skill-desc {
      margin: 0;
      color: var(--muted);
      font-size: 1.2rem;
      line-height: 1.6;
    }
  }

  .hint {
    margin: 0;
    color: var(--muted);
    font-size: 1.2rem;
  }

  .error {
    margin: 0;
    color: var(--fail);
    font-size: 1.2rem;
  }
}
</style>
