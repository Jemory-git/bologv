/**
 * 外置 skill 存储：<userData>/skills/<name>/SKILL.md。
 *
 * 与内置 skill 共用 @pkg/skills 的解析与序列化，保证「手写文件」与「UI 保存」两种来源
 * 产出的格式完全一致。目录格式是「一 skill 一目录」，用户可以把它当普通文件直接编辑。
 */

import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { formatSkill, parseSkill, type Skill } from '@pkg/skills'
import { APP_PATHS } from '../paths.ts'

const SKILL_FILE = 'SKILL.md'

/** 读取全部外置 skill；单个目录损坏只跳过并留痕，不影响启动与其他 skill。 */
export async function readUserSkills(): Promise<readonly Skill[]> {
  let entries
  try {
    entries = await readdir(APP_PATHS.skillsDir, { withFileTypes: true })
  } catch {
    // 目录不存在 = 用户还没建过外置 skill。
    return []
  }

  const skills: Skill[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    try {
      const skill = parseSkill(await readFile(join(APP_PATHS.skillsDir, entry.name, SKILL_FILE), 'utf8'))
      // 目录名是删除/更新的定位依据，与 name 不一致时拒绝加载，避免改错目标。
      if (skill.name !== entry.name) {
        console.warn(`[skills] 目录名与 skill 名不一致，已忽略：${entry.name}`)
        continue
      }
      skills.push(skill)
    } catch (error) {
      console.warn(`[skills] 跳过无法解析的 skill ${entry.name}：`, error)
    }
  }
  return skills
}

/** 写入（新建或覆盖）一个外置 skill；先写临时文件再 rename，避免留下半截内容。 */
export async function writeUserSkill(skill: Skill): Promise<void> {
  const dir = join(APP_PATHS.skillsDir, skill.name)
  await mkdir(dir, { recursive: true })
  const file = join(dir, SKILL_FILE)
  await writeFile(`${file}.tmp`, formatSkill(skill), 'utf8')
  await rename(`${file}.tmp`, file)
}

/** 删除外置 skill 目录；不存在时静默成功。 */
export async function removeUserSkill(name: string): Promise<void> {
  await rm(join(APP_PATHS.skillsDir, name), { recursive: true, force: true })
}
