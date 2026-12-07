<script setup lang="ts">
/**
 * skill 面板：内置 skill 只读查看，外置 skill 可新建 / 编辑 / 删除。
 *
 * 内容会影响模型行为，因此编辑走结构化表单：名称是目录标识、创建后不可改，
 * frontmatter 由后端生成，UI 只提交 uiName / description / body。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { createSkill, deleteSkill, getSkill, getSkills, updateSkill } from '@ui/http'
import type { SkillDetail, SkillSummary } from '../../shared/contracts/dto.ts'

//states
const skills = ref<readonly SkillSummary[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const saving = ref(false)
const deleting = ref(false)
const confirmingDelete = ref(false)

/** 面板形态：列表 / 查看内置 / 编辑外置 / 新建。 */
type Pane = { mode: 'list' } | { mode: 'view' | 'edit'; skill: SkillDetail } | { mode: 'create' }
const pane = ref<Pane>({ mode: 'list' })

const draft = reactive({ name: '', uiName: '', description: '', body: '' })
const viewed = computed(() => (pane.value.mode === 'view' ? pane.value.skill : null))

//methods
async function load(): Promise<void> {
  const [err, body] = await getSkills()
  loading.value = false
  if (err || body.code !== 0) {
    error.value = `加载 skill 失败：${body.msg || err?.message}`
    return
  }
  skills.value = body.data?.skills ?? []
}

async function open(name: string): Promise<void> {
  error.value = null
  confirmingDelete.value = false
  const [err, body] = await getSkill(name)
  if (err || body.code !== 0 || body.data?.skill === undefined) {
    error.value = `读取 skill 失败：${body.msg || err?.message}`
    return
  }
  const skill = body.data.skill
  if (skill.scope === 'builtin') {
    pane.value = { mode: 'view', skill }
    return
  }
  Object.assign(draft, { name: skill.name, uiName: skill.uiName, description: skill.description, body: skill.body })
  pane.value = { mode: 'edit', skill }
}

function openCreate(): void {
  error.value = null
  confirmingDelete.value = false
  Object.assign(draft, { name: '', uiName: '', description: '', body: '' })
  pane.value = { mode: 'create' }
}

function backToList(): void {
  error.value = null
  confirmingDelete.value = false
  pane.value = { mode: 'list' }
}

async function save(): Promise<void> {
  if (saving.value) return
  saving.value = true
  error.value = null

  const payload = {
    uiName: draft.uiName.trim(),
    description: draft.description.trim(),
    body: draft.body.trim(),
  }
  const [err, body] =
    pane.value.mode === 'create'
      ? await createSkill({ name: draft.name.trim(), ...payload })
      : await updateSkill(draft.name, payload)

  saving.value = false
  if (err || body.code !== 0) {
    error.value = `保存失败：${body.msg || err?.message}`
    return
  }
  await load()
  backToList()
}

async function remove(): Promise<void> {
  if (deleting.value) return
  deleting.value = true

  const [err, body] = await deleteSkill(draft.name)
  deleting.value = false
  if (err || body.code !== 0) {
    error.value = `删除失败：${body.msg || err?.message}`
    return
  }
  await load()
  backToList()
}

//hooks
onMounted(() => {
  void load()
})
</script>

<template>
  <div class="skills-modal thin-bar">
    <header class="toolbar">
      <p class="hint">
        {{ pane.mode === 'list' ? '内置 skill 随应用发布、只读；自定义 skill 存在本地，可随时修改。' : '' }}
      </p>
      <button v-if="pane.mode === 'list'" class="primary" type="button" @click="openCreate">新建 skill</button>
      <button v-else class="ghost" type="button" @click="backToList">← 返回列表</button>
    </header>

    <p v-if="error !== null" class="error">{{ error }}</p>

    <p v-if="loading" class="hint">加载中…</p>

    <ul v-else-if="pane.mode === 'list' && skills.length > 0" class="skill-grid">
      <li v-for="skill in skills" :key="skill.name" class="skill-card" @click="open(skill.name)">
        <header class="skill-head">
          <span class="skill-title">{{ skill.uiName }}</span>
          <span class="badge" :class="skill.scope">{{ skill.scope === 'builtin' ? '内置' : '自定义' }}</span>
        </header>
        <span class="skill-name">{{ skill.name }}</span>
        <p class="skill-desc">{{ skill.description }}</p>
      </li>
    </ul>

    <p v-else-if="pane.mode === 'list'" class="hint">还没有自定义 skill。</p>

    <form v-else-if="pane.mode === 'create' || pane.mode === 'edit'" class="skill-form" @submit.prevent="save">
      <label class="field">
        <span class="field-label">名称</span>
        <input v-model="draft.name" :disabled="pane.mode === 'edit'" maxlength="64"
          placeholder="kebab-case，如 image-edit" />
        <span class="field-tip">模型按这个名字引用 skill；创建后不可修改。</span>
      </label>
      <label class="field">
        <span class="field-label">展示名</span>
        <input v-model="draft.uiName" maxlength="40" placeholder="如 图片改造" />
      </label>
      <label class="field">
        <span class="field-label">适用场景</span>
        <input v-model="draft.description" maxlength="200" placeholder="一句话说明什么时候该用这个 skill" />
      </label>
      <label class="field body-field">
        <span class="field-label">流程正文</span>
        <textarea v-model="draft.body" rows="10" placeholder="写给模型看的步骤、判断标准与交付方式"></textarea>
      </label>

      <p v-if="confirmingDelete" class="delete-tip">
        删除后，历史对话中已展开的内容仍会保留，但之后无法再次加载该 skill。
      </p>

      <footer class="form-actions">
        <!-- 二次确认时原位换成「取消」，确认按钮另起一位，避免同一位置连点误删。 -->
        <template v-if="pane.mode === 'edit'">
          <button v-if="!confirmingDelete" type="button" class="danger" @click="confirmingDelete = true">
            删除 skill
          </button>
          <template v-else>
            <button type="button" class="ghost" @click="confirmingDelete = false">取消</button>
            <button type="button" class="danger solid" :disabled="deleting" @click="remove">
              {{ deleting ? '删除中…' : '确认删除' }}
            </button>
          </template>
        </template>
        <span class="spacer" />
        <button type="submit" class="primary" :disabled="saving">{{ saving ? '保存中…' : '保存' }}</button>
      </footer>
    </form>

    <article v-else-if="viewed !== null" class="skill-view">
      <header class="skill-head">
        <span class="skill-title">{{ viewed.uiName }}</span>
        <span class="badge builtin">内置</span>
      </header>
      <span class="skill-name">{{ viewed.name }}</span>
      <p class="skill-desc">{{ viewed.description }}</p>
      <pre class="skill-body">{{ viewed.body }}</pre>
    </article>
  </div>
</template>

<style scoped lang="scss">
.skills-modal {
  display: flex;
  flex-direction: column;
  gap: 1.2rem;
  height: 100%;
  min-height: 0;

  // —— 顶栏 ——
  .toolbar {
    display: flex;
    align-items: center;
    gap: 1.2rem;
    flex-shrink: 0;

    .hint {
      flex: 1;
      min-width: 0;
    }
  }

  // —— 卡片网格 ——
  .skill-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(26rem, 1fr));
    // 列表态的唯一滚动承担者：容器不滚，skill 多了在这里滚。
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    align-content: start;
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
    cursor: pointer;
    transition: border-color 120ms ease;

    &:hover {
      border-color: var(--accent-line);
    }
  }

  // —— 卡片 / 详情共用的头部 ——
  .skill-head {
    display: flex;
    align-items: center;
    gap: 0.8rem;

    .skill-title {
      font-size: 1.4rem;
      font-weight: 600;
      color: var(--text-strong);
    }

    .badge {
      padding: 0.1rem 0.6rem;
      border: 0.1rem solid var(--line);
      border-radius: 99.9rem;
      color: var(--muted);
      font-size: 1rem;

      &.builtin {
        border-color: var(--accent-line);
        color: var(--accent);
      }
    }
  }

  .skill-name {
    font: 1.1rem var(--mono);
    color: var(--muted);
  }

  .skill-desc {
    margin: 0;
    color: var(--muted);
    font-size: 1.2rem;
    line-height: 1.6;
  }

  // —— 内置 skill 只读详情 ——
  .skill-view {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    flex: 1 1 0;
    min-height: 0;

    .skill-body {
      flex: 1;
      min-height: 0;
      margin: 0;
      padding: 1.2rem;
      border-radius: 0.8rem;
      background: var(--panel-2);
      color: var(--text);
      font: 1.2rem/1.7 var(--mono);
      white-space: pre-wrap;
      overflow: auto;
    }
  }

  // —— 编辑表单 ——
  .skill-form {
    display: flex;
    flex-direction: column;
    gap: 1.2rem;
    // 填满列表之外的剩余高度，由 textarea 承担内部滚动。
    flex: 1 1 0;
    min-height: 0;

    .field {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;

      .field-label {
        color: var(--muted);
        font-size: 1.2rem;
      }

      input,
      textarea {
        padding: 0.8rem 1rem;
        border: 0.1rem solid var(--line);
        border-radius: 0.6rem;
        background: var(--panel);
        color: var(--text);
        font-size: 1.3rem;
        font-family: inherit;
        resize: none;

        &:focus {
          outline: none;
          border-color: var(--accent-line);
        }

        &:disabled {
          opacity: 0.6;
          cursor: not-allowed;
        }
      }

      textarea {
        flex: 1;
        min-height: 20rem;
        line-height: 1.7;
      }

      .field-tip {
        color: var(--muted);
        font-size: 1.1rem;
      }
    }

    .body-field {
      flex: 1;
      min-height: 0;
    }

    // 删除二次确认时的说明：解释「历史保留、未来不可加载」。
    .delete-tip {
      flex-shrink: 0;
      margin: 0;
      padding: 0.8rem 1rem;
      border: 0.1rem solid var(--line);
      border-radius: 0.6rem;
      background: var(--panel-2);
      color: var(--muted);
      font-size: 1.1rem;
      line-height: 1.6;
    }

    .form-actions {
      display: flex;
      align-items: center;
      gap: 0.8rem;
      flex-shrink: 0;
    }
  }

  // —— 通用 ——
  button {
    padding: 0.7rem 1.4rem;
    border-radius: 0.6rem;
    font-size: 1.2rem;
    cursor: pointer;

    &.primary {
      border: 0.1rem solid var(--accent-line);
      background: var(--accent-soft);
      color: var(--text);

      &:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }
    }

    &.ghost {
      border: 0.1rem solid var(--line);
      background: transparent;
      color: var(--muted);

      &:hover {
        color: var(--text);
      }
    }

    &.danger {
      border: 0.1rem solid var(--line);
      background: transparent;
      color: var(--fail);

      // 确认态：边框同色，位置也换了，双击不会落在原按钮上。
      &.solid {
        border-color: var(--fail);
      }

      &:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }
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

  .spacer {
    flex: 1;
  }
}
</style>
