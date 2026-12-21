/**
 * 沙箱配置读写：sandbox.json。形状：{ mode, srtWinPath?, approvalPolicy? }。
 * 文件缺失 → 写入默认（workspace：项目+暂存双根可写）；
 * 与 search 一致：通用读取只负责 JSON 损坏恢复，配置形状错误必须暴露，不静默回退。
 */

import { join } from 'node:path'
import { APP_PATHS } from '../paths.ts'
import { readJsonFile, writeJsonFile } from './json-file.ts'
import type { SandboxMode, SandboxNetworkSettings, SandboxSettings } from '@pkg/sandbox/types.ts'

const SANDBOX_FILE = join(APP_PATHS.settingsDir, 'sandbox.json')

const DEFAULT: SandboxSettings = { mode: 'workspace' }

const MODES: readonly SandboxMode[] = ['readonly', 'workspace', 'off']

export async function loadSandboxConfig(): Promise<SandboxSettings> {
  const raw = await readJsonFile<unknown>(SANDBOX_FILE, DEFAULT)
  return parseSandboxSettings(raw)
}

export async function saveSandboxConfig(settings: SandboxSettings): Promise<void> {
  await writeJsonFile(SANDBOX_FILE, settings)
}

/** 形状校验：mode 合法、srtWinPath 若存在须为非空字符串。读取与（阶段2的）PUT 边界共用。 */
export function parseSandboxSettings(raw: unknown): SandboxSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('sandbox.json must be an object')
  }
  const v = raw as Record<string, unknown>
  if (!MODES.includes(v.mode as SandboxMode)) {
    throw new Error('sandbox.json.mode is invalid')
  }
  const settings: SandboxSettings = { mode: v.mode as SandboxMode }
  if (v.approvalPolicy !== undefined) {
    if (v.approvalPolicy !== 'ask-dangerous' && v.approvalPolicy !== 'auto') {
      throw new Error('sandbox.json.approvalPolicy is invalid')
    }
    settings.approvalPolicy = v.approvalPolicy
  }
  if (v.srtWinPath !== undefined) {
    if (typeof v.srtWinPath !== 'string' || v.srtWinPath.trim() === '') {
      throw new Error('sandbox.json.srtWinPath must be a non-empty string')
    }
    settings.srtWinPath = v.srtWinPath.trim()
  }
  if (v.network !== undefined) {
    settings.network = parseNetworkSettings(v.network)
  }
  return settings
}

/** 网络策略校验：policy 枚举 + 域条目粗校验（精确规则由 srt 在注册时把关）。 */
function parseNetworkSettings(raw: unknown): SandboxNetworkSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('sandbox.json.network must be an object')
  }
  const v = raw as Record<string, unknown>
  if (v.policy !== 'deny-all' && v.policy !== 'allowlist') {
    throw new Error('sandbox.json.network.policy is invalid')
  }
  if (!Array.isArray(v.allowedDomains) || !v.allowedDomains.every((d) => typeof d === 'string')) {
    throw new Error('sandbox.json.network.allowedDomains must be an array of strings')
  }
  const domains = (v.allowedDomains as string[]).map((d) => d.trim()).filter((d) => d !== '')
  for (const d of domains) {
    if (d === '*' || !/^(\*\.)?[a-z0-9.-]+(:\d+)?$/i.test(d)) {
      throw new Error(`sandbox.json.network.allowedDomains 含非法条目：${d}`)
    }
  }
  return { policy: v.policy, allowedDomains: domains }
}