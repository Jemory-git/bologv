/**
 * 插件运行时状态读写：plugins.json。
 *   enabled —— 可切换插件的启用状态；fixed 插件永远启用，不写入。
 *   trusted —— 用户已确认信任的外置插件条目（信任模型见 ui/plugins/core/external.ts）。
 * 两者由不同交互写入（启停 / 信任确认），因此保存采用合并语义，避免一侧覆盖另一侧。
 */

import { join } from 'node:path'
import { APP_PATHS } from '../paths.ts'
import { readJsonFile, writeJsonFile } from '@pkg/fs'

const PLUGINS_FILE = join(APP_PATHS.settingsDir, 'plugins.json')

export interface PluginSettings {
  /** 可切换插件 id 列表；不包含 fixed 插件。 */
  enabled: string[]
  /** 已信任的外置插件条目，形如 `id@version`；清单无版本时就是 id。 */
  trusted: string[]
}

const DEFAULT: PluginSettings = { enabled: [], trusted: [] }

export async function loadPluginSettings(): Promise<PluginSettings> {
  return readJsonFile(PLUGINS_FILE, DEFAULT, { parse: parseSettings })
}

function parseSettings(raw: unknown): PluginSettings {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('plugins.json must be an object')
  }
  const enabled = (raw as Record<string, unknown>).enabled
  if (!Array.isArray(enabled) || enabled.some((id) => typeof id !== 'string')) {
    throw new Error('plugins.json enabled must be a string array')
  }
  // trusted 是后加字段：旧文件没有它时视为空，不报错。
  const trusted = (raw as Record<string, unknown>).trusted ?? []
  if (!Array.isArray(trusted) || trusted.some((key) => typeof key !== 'string')) {
    throw new Error('plugins.json trusted must be a string array')
  }
  return { enabled: enabled as string[], trusted: trusted as string[] }
}

/** 合并写入：只覆盖传入的字段，未传入的字段保持磁盘现值。 */
export async function savePluginSettings(patch: Partial<PluginSettings>): Promise<void> {
  const current = await loadPluginSettings()
  await writeJsonFile(PLUGINS_FILE, { ...current, ...patch })
}
