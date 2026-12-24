<script setup lang="ts">
/**
 * skill 面板：按归属分 tab 浏览；内置 skill 只读，外置 skill 可新建 / 编辑 / 删除。
 *
 * 同时存在两个维度：来源（内置 / 自定义）与归属（公共 / 指定 agent）。
 * tab 以归属为主视角，「自定义」是来源视角，因此一条自定义 skill 会同时出现在
 * 自己归属的 tab 与「自定义」tab 下。
 *
 * 新建的归属随 tab 决定：agent tab 下建私有 skill，其余 tab 下建共享 skill。
 * 内容会影响模型行为，因此编辑走结构化表单：名称与归属创建后不可改，
 * frontmatter 由后端生成，UI 只提交 uiName / description / body。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { createSkill, deleteSkill, getSkill, getSkills, updateSkill } from '@ui/http'
import { useAgentsStore } from '@ui/stores/agents.ts'
import type { SkillDetail, SkillOwner, SkillSummary } from '../../../shared/contracts/dto.ts'

//states
const skills = ref<readonly SkillSummary[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const saving = ref(false)
const deleting = ref(false)
const confirmingDelete = ref(false)
const agents = useAgentsStore()

/** agent tab 的 key 前缀；判断与截取共用同一常量。 */
const AGENT_TAB_PREFIX = 'agent:'

/** 分类 tab：'all' 全部 / 'shared' 公共 / 'user' 自定义 / `agent:<id>` 某 agent 私有。 */
const tab = ref<string>('all')

/** 面板形态：列表 / 查看内置 / 编辑外置 / 新建（携带目标归属）。 */
type Pane =
  | { mode: 'list' }
  | { mode: 'view' | 'edit'; skill: SkillDetail }
  | { mode: 'create'; owner: SkillOwner }
const pane = ref<Pane>({ mode: 'list' })

const draft = reactive({ name: '', uiName: '', description: '', body: '' })

const viewed = computed(() => (pane.value.mode === 'view' ? pane.value.skill : null))

interface SkillTab {
  key: string
  label: string
  count: number
}

/** tab 顺序即架构顺序：全部 → 公共 → 各 agent（按注册顺序）→ 自定义。 */
const tabs = computed<SkillTab[]>(() => [
  { key: 'all', label: '全部', count: skills.value.length },
  { key: 'shared', label: '公共', count: skills.value.filter((skill) => skill.owner === 'shared').length },
  ...agents.items.map((agent) => ({
    key: `${AGENT_TAB_PREFIX}${agent.id}`,
    label: agent.name,
    count: skills.value.filter((skill) => skill.owner === agent.id).length,
  })),
  { key: 'user', label: '自定义', count: skills.value.filter((skill) => skill.scope === 'user').length },
])

const visibleSkills = computed<readonly SkillSummary[]>(() =>
  skills.value.filter((skill) => inTab(skill, tab.value)),
)

/** 新建归属：agent tab 归该 agent，其余 tab 一律共享。 */
const createOwner = computed<SkillOwner>(() =>
  tab.value.startsWith(AGENT_TAB_PREFIX) ? tab.value.slice(AGENT_TAB_PREFIX.length) : 'shared',
)

/** 新建按钮随 tab 变，说清楚这次建出来的 skill 归谁。 */
const createLabel = computed(() =>
  createOwner.value === 'shared' ? '添加共享 skill' : `给${agents.nameOf(createOwner.value)}新增 skill`,
)

const listHint = computed(() => {
  if (tab.value === 'all') return '内置 skill 随应用发布、只读；自定义 skill 存在本地，可随时修改。'
  if (tab.value === 'shared') return '公共 skill 对所有 agent 可见。'
  if (tab.value === 'user') return '自定义 skill 存在本机，归属决定哪些 agent 能看到它。'
  return `${agents.nameOf(createOwner.value)} 可见 = 公共 skill + 它自己的私有 skill。`
})

const emptyText = computed(() => {
  if (tab.value === 'all') return '还没有任何 skill。'
  if (tab.value === 'shared') return '还没有公共 skill。'
  if (tab.value === 'user') return '还没有自定义 skill。'
  return `${agents.nameOf(createOwner.value)} 还没有私有 skill。`
})

/** 表单里的归属只读展示：新建看 tab，编辑看原归属（两者都不可改）。 */
const formOwnerLabel = computed(() => {
  const owner = pane.value.mode === 'create' ? pane.value.owner : pane.value.mode === 'edit' ? pane.value.skill.owner : null
  if (owner === null) return ''
  return owner === 'shared' ? '公共 · 所有 agent 可见' : `${agents.nameOf(owner)} · 仅该 agent 可见`
})

//methods
/** tab 过滤：'shared' 与 agent tab 按归属，'user' 按来源（自定义 skill 无论归属都算）。 */
function inTab(skill: SkillSummary, key: string): boolean {
  if (key === 'all') return true
  if (key === 'shared') return skill.owner === 'shared'
  if (key === 'user') return skill.scope === 'user'
  return skill.owner === key.slice(AGENT_TAB_PREFIX.length)
}

/** 卡片徽标：来源 + 归属合成一枚，避免两个徽标抢视线。 */
function badgeOf(skill: SkillSummary | SkillDetail): string {
  const source = skill.scope === 'builtin' ? '内置' : '自定义'
  return `${source} · ${skill.owner === 'shared' ? '公共' : agents.nameOf(skill.owner)}`
}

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
  // 归属在打开表单时定格：中途切 tab 不会改变这次要建到哪里。
  pane.value = { mode: 'create', owner: createOwner.value }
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
  const current = pane.value
  const [err, body] =
    current.mode === 'create'
      ? await createSkill({ name: draft.name.trim(), owner: current.owner, ...payload })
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
      <p class="hint">{{ pane.mode === 'list' ? listHint : '' }}</p>
      <button v-if="pane.mode === 'list'" class="primary" type="button" @click="openCreate">{{ createLabel }}</button>
      <button v-else class="ghost" type="button" @click="backToList">← 返回列表</button>
    </header>

    <!-- 分类：内置按归属分，自定义按来源单独成 tab -->
    <nav v-if="pane.mode === 'list'" class="tabs">
      <button v-for="item in tabs" :key="item.key" type="button" class="tab"
        :class="{ active: item.key === tab }" @click="tab = item.key">
        {{ item.label }}<span class="count">{{ item.count }}</span>
      </button>
    </nav>

    <p v-if="error !== null" class="error">{{ error }}</p>

    <p v-if="loading" class="hint">加载中…</p>

    <ul v-else-if="pane.mode === 'list' && visibleSkills.length > 0" class="skill-grid">
      <li v-for="skill in visibleSkills" :key="skill.name" class="skill-card" @click="open(skill.name)">
        <header class="skill-head">
          <span class="skill-title">{{ skill.uiName }}</span>
          <span class="badge" :class="skill.scope">{{ badgeOf(skill) }}</span>
        </header>
        <span class="skill-name">{{ skill.name }}</span>
        <p class="skill-desc">{{ skill.description }}</p>
      </li>
    </ul>

    <p v-else-if="pane.mode === 'list'" class="hint">{{ emptyText }}</p>

    <form v-else-if="pane.mode === 'create' || pane.mode === 'edit'" class="skill-form" @submit.prevent="save">
      <p class="owner-line">归属：{{ formOwnerLabel }}</p>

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
        <span class="badge" :class="viewed.scope">{{ badgeOf(viewed) }}</span>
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

  // —— 分类 tab ——
  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
    flex-shrink: 0;

    .tab {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.5rem 1.1rem;
      border: 0.1rem solid var(--line);
      border-radius: 99.9rem;
      background: transparent;
      color: var(--muted);
      font-size: 1.2rem;
      cursor: pointer;

      &:hover {
        border-color: var(--accent-line);
        color: var(--text);
      }

      &.active {
        border-color: var(--accent-line);
        background: var(--accent-soft);
        color: var(--text);
      }

      .count {
        color: var(--muted);
        font: 1.1rem var(--mono);
      }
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
      white-space: nowrap;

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

    // 归属是创建时定格的事实，只读展示，不给输入框。
    .owner-line {
      flex-shrink: 0;
      margin: 0;
      color: var(--muted);
      font-size: 1.2rem;
    }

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
