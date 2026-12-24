<script setup lang="ts">
  /**
   * 沙箱设置：保护档位 + 窄审批策略 + 当前保护状态。
   *
   * 数据源是 sandbox store：打开时 load() 取设置现值与状态快照；
   * 选项点击即保存（与工具配置页同范式）。档位切换在服务端异步生效
   * （Windows 首次授权可能耗时较长），期间显示「生效中」，状态经 IPC 回流后落定。
   *
   * 降级态（level=degraded）必须明示：强制层不可用时危险操作靠审批兜底，
   * 用户有权知道自己此刻不在 OS 级保护之下。
   */

  // ———————————— imports ————————————
  import { computed, onMounted, ref, watch } from 'vue'
  import { useSandboxStore } from '@ui/stores/sandbox.ts'
  import { PRESET_ALLOWED_DOMAINS } from '../../../shared/contracts/dto.ts'
  import type { ApprovalPolicy, SandboxMode, SandboxNetworkSettings } from '../../../shared/contracts/dto.ts'

  // ============================================================================
  // states
  // ============================================================================

  const sandbox = useSandboxStore()

  const loading = ref(true)
  const error = ref<string | null>(null)

  const MODE_OPTIONS: { value: SandboxMode; label: string; description: string }[] = [
    {
      value: 'workspace',
      label: '工作区可写（默认）',
      description: '项目目录与暂存目录可写，其余位置只读。日常推荐。',
    },
    {
      value: 'readonly',
      label: '全盘只读',
      description: '任何位置都不可写。最严格，写入类工具会失败。',
    },
    {
      value: 'off',
      label: '关闭沙箱',
      description: '命令不经系统级隔离直接执行，仅剩审批策略兜底。不建议。',
    },
  ]

  const POLICY_OPTIONS: { value: ApprovalPolicy; label: string; description: string }[] = [
    {
      value: 'ask-dangerous',
      label: '危险操作先问我（默认）',
      description: '删除、格式化、下载执行等语义危险操作逐次征询；普通命令不打扰。',
    },
    {
      value: 'auto',
      label: '自动放行',
      description: '不弹审批卡。注意：强制层不可用（降级态）时危险操作仍必审，此项不可绕过。',
    },
  ]

  const NETWORK_OPTIONS: { value: SandboxNetworkSettings['policy']; label: string; description: string }[] = [
    {
      value: 'allowlist',
      label: '白名单 + 陌生域问我（默认）',
      description: '预置与自定义白名单内的域名直接放行；白名单外的访问逐次征询。',
    },
    {
      value: 'deny-all',
      label: '全部禁止',
      description: '沙箱内命令一律不可出网（含白名单）。需要联网的任务会失败。',
    },
  ]

  /** 白名单编辑缓冲（每行一条；显式点保存才提交）。 */
  const domainsText = ref('')

  /** 安装结果提示（取消/失败；成功后由状态横幅接管）。 */
  const installHint = ref<string | null>(null)

  // ============================================================================
  // computed
  // ============================================================================

  const mode = computed<SandboxMode>(() => sandbox.settings?.mode ?? 'workspace')
  const policy = computed<ApprovalPolicy>(() => sandbox.settings?.approvalPolicy ?? 'ask-dangerous')
  const networkPolicy = computed<SandboxNetworkSettings['policy']>(() => sandbox.settings?.network?.policy ?? 'allowlist')
  /** 自定义域（不含预置；预置始终生效，单独展示）。 */
  const customDomains = computed<string[]>(() => sandbox.settings?.network?.allowedDomains ?? [])

  /** 保护状态横幅：正常 / 降级警示 / 关闭警示。 */
  const banner = computed<{ tone: 'ok' | 'warn' | 'fail'; text: string } | null>(() => {
    const status = sandbox.status
    if (status === null) return null
    if (status.mode === 'off') {
      return { tone: 'fail', text: '沙箱已关闭：命令不受系统级隔离保护，请谨慎使用。' }
    }
    if (status.level === 'initializing') {
      return { tone: 'ok', text: '系统级沙箱正在初始化：完成前命令会等待，危险操作逐次征询。' }
    }
    if (status.level === 'degraded') {
      // reason 有值＝初始化失败/平台不支持（含 initialized=false 的失败态）；无值才是待启动。
      if (status.reason === undefined && !status.initialized) {
        return { tone: 'ok', text: '沙箱待启动：发出首条消息时初始化；生效前危险操作逐次征询。' }
      }
      return {
        tone: 'warn',
        text: `系统级沙箱不可用，已降级为审批保护${status.reason !== undefined ? `：${status.reason}` : ''}。危险操作仍会逐次征询。`,
      }
    }
    return { tone: 'ok', text: '系统级沙箱保护中：命令在受限进程内执行。' }
  })

  /** Windows 且组件未安装/需升级时显示安装节（含进行中与结果提示）。 */
  const showInstall = computed(() => {
    const s = sandbox.installState
    if (s === null || sandbox.status?.platform !== 'win32') return false
    return s.needsInstall || s.installing || s.lastCancelled === true || s.lastError !== undefined
  })

  // ============================================================================
  // methods
  // ============================================================================

  async function runInstall(): Promise<void> {
    installHint.value = null
    const err = await sandbox.install()
    if (err !== null) installHint.value = err
  }

  async function selectMode(value: SandboxMode): Promise<void> {
    if (value === mode.value || sandbox.saving) return
    error.value = await sandbox.save({ mode: value })
  }

  async function selectPolicy(value: ApprovalPolicy): Promise<void> {
    if (value === policy.value || sandbox.saving) return
    error.value = await sandbox.save({ approvalPolicy: value })
  }

  async function selectNetworkPolicy(value: SandboxNetworkSettings['policy']): Promise<void> {
    if (value === networkPolicy.value || sandbox.saving) return
    error.value = await sandbox.save({ network: { policy: value, allowedDomains: customDomains.value } })
  }

  async function saveDomains(): Promise<void> {
    if (sandbox.saving) return
    const domains = [...new Set(domainsText.value.split('\n').map((d) => d.trim()).filter((d) => d !== ''))]
    error.value = await sandbox.save({ network: { policy: networkPolicy.value, allowedDomains: domains } })
    if (error.value === null) domainsText.value = domains.join('\n')
  }

  // ============================================================================
  // hooks
  // ============================================================================

  onMounted(async () => {
    const loadErr = await sandbox.load()
    loading.value = false
    if (loadErr !== null) error.value = loadErr
    domainsText.value = customDomains.value.join('\n')
  })

  // 安装落定（installing 由真变假）：取消/失败给提示，成功清空（横幅接管）。
  watch(() => sandbox.installState, (next, prev) => {
    if (prev?.installing !== true || next === null || next.installing) return
    if (next.lastCancelled === true) installHint.value = '已取消安装，可随时重试；期间危险操作仍会逐次征询。'
    else if (next.lastError !== undefined) installHint.value = `安装失败：${next.lastError}。危险操作仍会逐次征询。`
    else installHint.value = null
  })
</script>

<template>
  <div class="sandbox-modal">
    <div v-if="loading" class="empty-hint">加载中…</div>
    <template v-else>
      <!-- 当前保护状态 -->
      <section class="section">
        <h4>当前保护状态</h4>
        <p v-if="sandbox.switching" class="banner warn">档位切换生效中，状态稍后自动更新…</p>
        <p v-else-if="banner !== null" class="banner" :class="banner.tone">{{ banner.text }}</p>
        <p v-else class="empty-hint">状态未知</p>
      </section>

      <!-- Windows 组件安装引导 -->
      <section v-if="showInstall" class="section">
        <h4>系统沙箱组件</h4>
        <p v-if="sandbox.installState?.installing" class="banner warn">
          安装进行中：请在系统弹窗中确认管理员授权（一次即可），随后自动完成组件配置…
        </p>
        <template v-else>
          <p class="network-note">
            {{ sandbox.installState?.needsUpgrade === true
              ? '已安装的沙箱组件版本过旧，需重新安装升级后才能启用系统级保护。'
              : '尚未安装系统沙箱组件（沙箱账户与网络围栏）。安装需管理员确认一次；未安装期间危险操作靠审批兜底。' }}
          </p>
          <div class="domains-actions">
            <button type="button" class="save-btn" @click="runInstall">
              {{ sandbox.installState?.needsUpgrade === true ? '重新安装组件（需管理员确认一次）' : '安装系统沙箱组件（需管理员确认一次）' }}
            </button>
          </div>
        </template>
        <p v-if="installHint !== null" class="form-error">{{ installHint }}</p>
      </section>

      <!-- 保护档位 -->
      <section class="section">
        <h4>保护档位</h4>
        <label v-for="option in MODE_OPTIONS" :key="option.value" class="option"
          :class="{ active: mode === option.value }">
          <input type="radio" name="sandbox-mode" :value="option.value" :checked="mode === option.value"
            :disabled="sandbox.saving || sandbox.switching" @change="selectMode(option.value)" />
          <span class="option-body">
            <span class="option-label">{{ option.label }}</span>
            <span class="option-desc">{{ option.description }}</span>
          </span>
        </label>
      </section>

      <!-- 审批策略 -->
      <section class="section">
        <h4>审批策略</h4>
        <label v-for="option in POLICY_OPTIONS" :key="option.value" class="option"
          :class="{ active: policy === option.value }">
          <input type="radio" name="approval-policy" :value="option.value" :checked="policy === option.value"
            :disabled="sandbox.saving" @change="selectPolicy(option.value)" />
          <span class="option-body">
            <span class="option-label">{{ option.label }}</span>
            <span class="option-desc">{{ option.description }}</span>
          </span>
        </label>
      </section>

      <!-- 网络策略 -->
      <section class="section">
        <h4>网络</h4>
        <label v-for="option in NETWORK_OPTIONS" :key="option.value" class="option"
          :class="{ active: networkPolicy === option.value }">
          <input type="radio" name="network-policy" :value="option.value" :checked="networkPolicy === option.value"
            :disabled="sandbox.saving" @change="selectNetworkPolicy(option.value)" />
          <span class="option-body">
            <span class="option-label">{{ option.label }}</span>
            <span class="option-desc">{{ option.description }}</span>
          </span>
        </label>
        <p class="network-note">
          预置放行（始终生效）：{{ PRESET_ALLOWED_DOMAINS.join('、') }}。
          网络拦截针对普通工具流量，不是绝对隔离；沙箱内系统 curl / PowerShell 下载不可用，请用 Node / Python 联网。
          「关闭沙箱」档位下网络不受控。
        </p>
        <textarea v-model="domainsText" class="domains-input" rows="5" spellcheck="false"
          placeholder="自定义追加域名，每行一条，如 example.com 或 *.example.org"></textarea>
        <div class="domains-actions">
          <button type="button" class="save-btn" :disabled="sandbox.saving" @click="saveDomains">保存白名单</button>
        </div>
      </section>

      <footer class="form-actions">
        <p v-if="error" class="form-error">{{ error }}</p>
        <p v-else-if="sandbox.saving" class="form-hint">保存中…</p>
        <div class="spacer" />
      </footer>
    </template>
  </div>
</template>

<style scoped lang="scss">
.sandbox-modal {
  display: flex;
  flex-direction: column;
  gap: 2rem;
  height: 100%;
  min-height: 0;
  overflow-y: auto;

  .section {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;

    h4 {
      margin: 0;
      font-size: 1.2rem;
      font-weight: 600;
      color: var(--text-strong);
    }

    .form-error {
      color: var(--fail);
      font-size: 1.2rem;
      margin: 0;
    }
  }

  .banner {
    margin: 0;
    padding: 0.8rem 1rem;
    border-radius: 0.5rem;
    font-size: 1.2rem;
    line-height: 1.6;

    &.ok {
      color: var(--ok);
      background: rgba(89, 201, 141, 0.08);
      border: 0.1rem solid rgba(89, 201, 141, 0.3);
    }

    &.warn {
      color: var(--warn);
      background: var(--warn-soft);
      border: 0.1rem solid var(--warn-line);
    }

    &.fail {
      color: var(--fail);
      background: rgba(240, 115, 106, 0.08);
      border: 0.1rem solid rgba(240, 115, 106, 0.3);
    }
  }

  .option {
    display: flex;
    align-items: flex-start;
    gap: 0.8rem;
    padding: 0.8rem 1rem;
    border: 0.1rem solid var(--line);
    border-radius: 0.6rem;
    cursor: pointer;

    input {
      margin-top: 0.3rem;
      accent-color: var(--accent);
    }

    &:hover {
      background: var(--panel-2);
    }

    &.active {
      border-color: var(--accent-line);
      background: var(--accent-soft);
    }

    .option-body {
      display: flex;
      flex-direction: column;
      gap: 0.2rem;
      min-width: 0;
    }

    .option-label {
      font-size: 1.3rem;
      color: var(--text);
    }

    .option-desc {
      font-size: 1.1rem;
      line-height: 1.5;
      color: var(--muted);
    }
  }

  .network-note {
    margin: 0;
    font-size: 1.1rem;
    line-height: 1.6;
    color: var(--muted);
  }

  .domains-input {
    padding: 0.6rem 0.8rem;
    border: 0.1rem solid var(--line);
    border-radius: 0.5rem;
    background: var(--panel-2);
    color: var(--text);
    font: 1.1rem/1.6 var(--mono);
    resize: vertical;
  }

  .domains-actions {
    display: flex;

    .save-btn {
      padding: 0.4rem 1.2rem;
      border: 0.1rem solid var(--accent-line);
      border-radius: 0.5rem;
      background: var(--panel-2);
      color: var(--accent);
      font-size: 1.2rem;
      cursor: pointer;

      &:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
    }
  }

  .form-actions {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding-top: 1.2rem;
    border-top: 0.1rem solid var(--line);

    .form-error {
      color: var(--fail);
      font-size: 1.2rem;
      margin: 0;
    }

    .form-hint {
      color: var(--muted);
      font-size: 1.2rem;
      margin: 0;
    }
  }

  .empty-hint {
    font-size: 1.2rem;
    color: var(--muted);
    margin: 0;
  }

  .spacer {
    flex: 1;
  }
}
</style>