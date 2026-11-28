<script setup lang="ts">
/**
 * 模型偏好：按类别组织，两个正交区块。
 *
 *   左：该类别用哪个模型（单选 = 默认模型）
 *   右：该类别的全局默认参数（当前仅图片），与选中哪个模型无关
 *
 * 之所以按类别而不是按厂商组织：同一类模型分散在多个厂商下，
 * 按厂商摆放会出现多个「默认」标记；按类别才能保证每类恰好一个选择。
 *
 * 不同于对话页的即时选择，本弹窗是表单：点击保存才写入。
 */

// ———————————— imports ————————————
import { computed, onMounted, ref, watch } from 'vue'
import { useModelsStore } from '@ui/stores/models.ts'

import type { ImageParams, ModelPreferences } from '@pkg/models'
import type { ModelCategory, ModelRef } from '@pkg/models/types.ts'
import type { ModelOption } from '@ui/stores/models.ts'

// ============================================================================
// states
// ============================================================================

/** 可配置偏好的类别；音频、视频的类别级参数尚未定义，暂不列出。 */
type PreferenceCategory = Extract<ModelCategory, 'language' | 'image'>

interface CategoryTab {
  category: PreferenceCategory
  label: string
}

interface ImageParameterDraft {
  useSize: boolean
  width: number | null
  height: number | null
  watermark: boolean
}

const CATEGORY_TABS: readonly CategoryTab[] = [
  { category: 'language', label: '语言模型' },
  { category: 'image', label: '图片模型' },
]

const models = useModelsStore()
const activeCategory = ref<PreferenceCategory>('language')
const draftDefaults = ref<Partial<Record<PreferenceCategory, ModelRef | ''>>>({})
const draftImage = ref<ImageParameterDraft>({ useSize: false, width: null, height: null, watermark: false })
const loading = ref(true)
const saving = ref(false)
const error = ref<string | null>(null)

// ============================================================================
// computed
// ============================================================================

/** 只展示有模型的类别：没有该类模型时，默认与参数都无从设置。 */
const tabs = computed<CategoryTab[]>(() =>
  CATEGORY_TABS.filter((tab) => models.optionsFor(tab.category).length > 0),
)

const activeOptions = computed<ModelOption[]>(() => models.optionsFor(activeCategory.value))

const selectedRef = computed<ModelRef | ''>(() => draftDefaults.value[activeCategory.value] ?? '')

// ============================================================================
// methods
// ============================================================================

/** 用生效偏好重建草稿。 */
function resetDraft(): void {
  draftDefaults.value = { ...models.preferences.defaults }

  const image = models.preferences.params.image
  draftImage.value = {
    useSize: image?.size !== undefined,
    width: image?.size?.width ?? null,
    height: image?.size?.height ?? null,
    watermark: image?.watermark ?? false,
  }
}

/** 草稿 → 偏好；非法输入返回错误文案。 */
function buildPreferences(): ModelPreferences | string {
  const defaults: ModelPreferences['defaults'] = {}
  for (const tab of tabs.value) {
    const modelRef = draftDefaults.value[tab.category]
    if (modelRef === undefined || modelRef === '') continue
    if (!models.optionsFor(tab.category).some((option) => option.model.id === modelRef)) {
      return `${tab.label}的默认选择已失效，请重新选择`
    }
    defaults[tab.category] = modelRef
  }

  return { defaults, params: buildParams() }
}

function buildParams(): ModelPreferences['params'] {
  const image: ImageParams = {}
  if (draftImage.value.useSize && draftImage.value.width !== null && draftImage.value.height !== null) {
    image.size = { width: draftImage.value.width, height: draftImage.value.height }
  }
  if (draftImage.value.watermark) image.watermark = true
  return Object.keys(image).length > 0 ? { image } : {}
}

function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0
}

/** 尺寸与格式校验集中在保存前，避免把非法值交给写入边界。 */
function validate(): string | null {
  if (!draftImage.value.useSize) return null
  const { width, height } = draftImage.value
  if (width === null || height === null) return '输出尺寸需要同时填写宽度与高度'
  if (!isPositiveInteger(width) || !isPositiveInteger(height)) return '输出尺寸必须是正整数'
  return null
}

async function handleSave(): Promise<void> {
  const invalid = validate()
  if (invalid !== null) {
    error.value = invalid
    return
  }

  const preferences = buildPreferences()
  if (typeof preferences === 'string') {
    error.value = preferences
    return
  }

  saving.value = true
  error.value = await models.savePreferences(preferences)
  saving.value = false
}

// ============================================================================
// events
// ============================================================================
// (无)

// ============================================================================
// hooks
// ============================================================================

watch(
  tabs,
  (list) => {
    if (!list.some((tab) => tab.category === activeCategory.value)) {
      activeCategory.value = list[0]?.category ?? 'language'
    }
  },
  { immediate: true },
)

onMounted(async () => {
  const loadErr = await models.load()
  loading.value = false
  if (loadErr !== null) {
    error.value = loadErr
    return
  }
  resetDraft()
})

// ============================================================================
// expose
// ============================================================================
// (无)
</script>

<template>
  <div class="model-preferences thin-bar">
    <div v-if="loading" class="empty-hint">加载中…</div>

    <template v-else-if="tabs.length > 0">
      <!-- 类别 TAB -->
      <nav class="category-tabs" role="tablist" aria-label="模型类别">
        <button v-for="tab in tabs" :key="tab.category" type="button" role="tab" class="tab"
          :class="{ active: tab.category === activeCategory }" :aria-selected="tab.category === activeCategory"
          @click="activeCategory = tab.category">
          {{ tab.label }}
          <span class="count">{{ models.optionsFor(tab.category).length }}</span>
        </button>
      </nav>

      <div class="preference-body">
        <!-- 左：该类别的默认模型 -->
        <aside class="model-pane thin-bar">
          <header class="pane-heading">
            <h4>默认模型</h4>
            <p>选择需要调用的模型</p>
          </header>

          <div class="model-list" role="radiogroup" :aria-label="`默认${activeCategory === 'image' ? '图片' : '语言'}模型`">
            <label v-for="option in activeOptions" :key="option.model.id" class="model-row"
              :class="{ active: option.model.id === selectedRef }">
              <input v-model="draftDefaults[activeCategory]" type="radio" name="preference-default"
                :value="option.model.id" />
              <span class="model-text">
                <span class="model-id">{{ option.model.modelId }}</span>
                <span class="vendor-name">{{ option.vendor.name || '(未命名厂商)' }}</span>
              </span>
            </label>
          </div>
        </aside>

        <!-- 右：该类别的全局参数 -->
        <section class="parameter-pane">
          <header class="pane-heading">
            <h4>{{ activeCategory === 'image' ? '图片默认参数' : '语言默认参数' }}</h4>
            <p v-if="activeCategory === 'image'">
              对全部图片模型生效；切换默认模型不会改变这里的设置。
            </p>
          </header>

          <template v-if="activeCategory === 'image'">
            <div class="parameter-form">
              <label class="switch-field">
                <input v-model="draftImage.useSize" type="checkbox" />
                <span>指定输出尺寸</span>
              </label>

              <div v-if="draftImage.useSize" class="size-inputs">
                <input v-model.number="draftImage.width" type="number" min="1" step="1" class="input"
                  placeholder="宽度" />
                <span class="size-separator">×</span>
                <input v-model.number="draftImage.height" type="number" min="1" step="1" class="input"
                  placeholder="高度" />
                <span class="size-unit">像素</span>
              </div>
              <p v-else class="field-hint">未指定时由各模型自行决定输出尺寸。</p>

              <label class="switch-field">
                <input v-model="draftImage.watermark" type="checkbox" />
                <span>添加水印</span>
              </label>
            </div>
          </template>

          <p v-else class="empty-hint">语言模型暂无类别级默认参数。</p>
        </section>
      </div>

      <footer class="form-actions">
        <p v-if="error" class="form-error">{{ error }}</p>
        <div class="spacer" />
        <button type="button" class="btn btn-primary" :disabled="saving" @click="handleSave">
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </footer>
    </template>

    <p v-else class="empty-hint">还没有可配置的模型，请先在「配置模型」中添加。</p>
  </div>
</template>

<style scoped lang="scss">
/* ==========================================================================
   Structure: .model-preferences > .category-tabs + .preference-body(.model-pane | .parameter-pane) + .form-actions
   ========================================================================== */

.model-preferences {
  display: flex;
  flex-direction: column;
  gap: 1.6rem;
  height: 100%;
  min-height: 0;

  /* —— 类别 TAB —— */
  .category-tabs {
    display: flex;
    flex: none;
    gap: 0.4rem;
    padding-bottom: 0.8rem;
    border-bottom: 0.1rem solid var(--line);

    .tab {
      display: inline-flex;
      align-items: center;
      gap: 0.6rem;
      padding: 0.6rem 1.2rem;
      border: 0.1rem solid transparent;
      border-radius: 0.6rem;
      background: transparent;
      color: var(--muted);
      font-size: 1.3rem;
      cursor: pointer;
      transition:
        background 0.14s,
        color 0.14s,
        border-color 0.14s;

      &:hover {
        background: var(--panel-2);
        color: var(--text);
      }

      &.active {
        border-color: var(--accent-line);
        background: var(--accent-soft);
        color: var(--text);
      }

      .count {
        padding: 0 0.5rem;
        border-radius: 99rem;
        background: var(--panel-2);
        color: var(--muted);
        font-size: 1rem;
        line-height: 1.8;
      }
    }
  }

  /* —— 左选择 + 右参数 —— */
  .preference-body {
    display: flex;
    flex: 1;
    gap: 2rem;
    min-height: 0;

    .pane-heading {
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
      margin-bottom: 1.2rem;

      h4 {
        margin: 0;
        color: var(--text);
        font-size: 1.4rem;
      }

      p {
        margin: 0;
        color: var(--muted);
        font-size: 1.1rem;
        line-height: 1.5;
      }
    }

    .model-pane {
      display: flex;
      flex: none;
      flex-direction: column;
      width: 28rem;
      padding-right: 1.6rem;
      overflow-y: auto;
      border-right: 0.1rem solid var(--line);

      .model-list {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
      }

      .model-row {
        display: flex;
        align-items: flex-start;
        gap: 0.9rem;
        padding: 0.8rem 1rem;
        border-radius: 0.6rem;
        cursor: pointer;
        transition:
          background 0.14s,
          color 0.14s;

        &:hover {
          background: var(--panel-2);
        }

        &.active {
          background: var(--accent-soft);
        }

        input[type='radio'] {
          flex: none;
          margin-top: 0.3rem;
          accent-color: var(--accent);
          cursor: pointer;
        }

        .model-text {
          display: flex;
          flex-direction: column;
          gap: 0.2rem;
          min-width: 0;

          .model-id {
            overflow: hidden;
            color: var(--text);
            font-size: 1.2rem;
            text-overflow: ellipsis;
            white-space: nowrap;
          }

          .vendor-name {
            overflow: hidden;
            color: var(--muted);
            font-size: 1.05rem;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
        }
      }
    }

    .parameter-pane {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      overflow-y: auto;

      .parameter-form {
        display: flex;
        flex-direction: column;
        gap: 1.4rem;

        .switch-field {
          display: inline-flex;
          align-items: center;
          gap: 0.6rem;
          color: var(--text);
          font-size: 1.2rem;
          cursor: pointer;

          input[type='checkbox'] {
            accent-color: var(--accent);
            cursor: pointer;
          }
        }

        .size-inputs {
          display: flex;
          align-items: center;
          gap: 0.8rem;
          max-width: 32rem;

          .input {
            min-width: 0;
          }

          .size-separator,
          .size-unit {
            white-space: nowrap;
            color: var(--muted);
            font-size: 1.1rem;
          }
        }

        .field-hint {
          margin: 0;
          color: var(--muted);
          font-size: 1.05rem;
        }
      }
    }
  }

  /* —— 底部动作 —— */
  .form-actions {
    display: flex;
    flex: none;
    align-items: center;
    gap: 1rem;
    padding-top: 0.8rem;
    border-top: 0.1rem solid var(--line);

    .form-error {
      margin: 0;
      color: var(--danger, #e74c3c);
      font-size: 1.15rem;
    }

    .spacer {
      flex: 1;
    }
  }

  .btn {
    padding: 0.6rem 1.4rem;
    border-radius: 0.5rem;
    border: none;
    font-size: 1.3rem;
    cursor: pointer;

    &:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    &.btn-small {
      padding: 0.3rem 0.9rem;
      font-size: 1.1rem;
    }

    &.btn-ghost {
      background: transparent;
      color: var(--muted);

      &:hover {
        background: var(--panel-2);
        color: var(--text);
      }
    }

    &.btn-primary {
      background: var(--accent);
      color: #fff;

      &:hover:not(:disabled) {
        filter: brightness(1.1);
      }
    }
  }

  .empty-hint {
    margin: 1rem 0;
    color: var(--muted);
    font-size: 1.15rem;
    line-height: 1.6;
  }
}
</style>
