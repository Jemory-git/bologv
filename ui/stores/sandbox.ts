/**
 * 沙箱 UI 状态：保护状态快照 + 用户设置。
 *
 * status 有两个来源：启动/打开设置页时 GET 拉取，运行中经 sandbox/status IPC 推送；
 * 两者都是全量快照，直接覆盖（晚到的就是更新的事实）。
 * 档位切换在服务端异步生效（setMode 可能耗时数十秒）：save 提交后置 switching，
 * 状态事件回流（apply）时清除——期间界面显示「生效中」，不假装已切换。
 */

import { defineStore } from 'pinia'
import { ref } from 'vue'
import { getSandboxSettings, installSandbox, setSandboxSettings } from '@ui/http'
import type {
  SandboxInstallState,
  SandboxSettings,
  SandboxSettingsPutRequest,
  SandboxStatus,
} from '../../shared/contracts/dto.ts'

export const useSandboxStore = defineStore('sandbox', () => {
  //states
  /** 当前保护状态；null 表示尚未取到（启动空窗期）。 */
  const status = ref<SandboxStatus | null>(null)
  /** 磁盘设置现值；null 表示尚未加载。 */
  const settings = ref<SandboxSettings | null>(null)
  const saving = ref(false)
  /** 档位已提交、等待 setMode 完成并回流状态事件。 */
  const switching = ref(false)
  /** Windows 组件安装状态；null 表示尚未取到（非 Windows 恒已就绪）。 */
  const installState = ref<SandboxInstallState | null>(null)

  //methods
  async function load(): Promise<string | null> {
    const [err, body] = await getSandboxSettings()
    if (err !== null || body.code !== 0) return `加载沙箱设置失败：${body.msg || err?.message}`
    settings.value = body.data?.settings ?? null
    status.value = body.data?.status ?? null
    installState.value = body.data?.installState ?? null
    return null
  }

  /** 接收一次状态快照（IPC 推送）；档位切换随之落定。安装结果也经此回流 → 重拉安装状态。 */
  function apply(next: SandboxStatus): void {
    const wasInstalling = installState.value?.installing === true
    status.value = next
    // 过渡事件只是中间态：等最终 active/degraded 回流再结束「生效中」。
    if (next.level !== 'initializing') switching.value = false
    if (settings.value !== null) settings.value = { ...settings.value, mode: next.mode }
    if (wasInstalling) void load()
  }

  /** 发起 Windows 组件安装（一次 UAC）；结果经状态回流后 load 刷新。 */
  async function install(): Promise<string | null> {
    const [err, body] = await installSandbox()
    if (err !== null || body.code !== 0) return `发起安装失败：${body.msg || err?.message}`
    if (installState.value !== null) installState.value = { ...installState.value, installing: true }
    return null
  }

  /** 局部保存；成功后本地同步设置现值。档位变化时进入 switching 等待状态回流。 */
  async function save(patch: SandboxSettingsPutRequest): Promise<string | null> {
    saving.value = true
    const [err, body] = await setSandboxSettings(patch)
    saving.value = false
    if (err !== null || body.code !== 0) return `保存失败：${body.msg || err?.message}`
    if (settings.value !== null) settings.value = { ...settings.value, ...patch }
    if (patch.mode !== undefined && patch.mode !== status.value?.mode) switching.value = true
    return null
  }

  //expose
  return { status, settings, saving, switching, installState, load, apply, save, install }
})