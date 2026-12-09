/**
 * 外置 skill 存储：按归属分区，一个 skill 一个目录。
 *
 *   <userData>/skills/shared/<name>/SKILL.md          共享，所有 agent 可见
 *   <userData>/skills/agents/<agentId>/<name>/SKILL.md 该 agent 私有
 *
 * 归属只由所在目录决定，文件里不重复记一份（避免两处不一致）。
 * 与内置 skill 共用 @pkg/skills 的解析与序列化，保证「手写文件」与「UI 保存」产出一致。
 */

import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { formatSkill, parseSkill, type OwnedSkill, type Skill, type SkillOwner } from '@pkg/skills'
import { APP_PATHS } from '../paths.ts'

const SKILL_FILE = 'SKILL.md'

/** 读取全部外置 skill；单个目录损坏只跳过并留痕，不影响启动与其他 skill。 */
export async function readUserSkills(): Promise<readonly OwnedSkill[]> {
  const owned: OwnedSkill[] = [
    ...(await readSkillsIn('shared', APP_PATHS.sharedSkillsDir)),
  ]
  // agent 私有区按 agentId 再分一层：目录名即归属。
  for (const agentId of await listDirs(APP_PATHS.agentSkillsDir)) {
    owned.push(...(await readSkillsIn(agentId, join(APP_PATHS.agentSkillsDir, agentId))))
  }
  return owned
}

/**
 * 写入（新建或覆盖）一个外置 skill；先写临时文件再 rename，避免留下半截内容。
 * 返回落盘目录，供调用方向用户回报位置。
 */
export async function writeUserSkill(skill: Skill, owner: SkillOwner): Promise<string> {
  const dir = skillDir(owner, skill.name)
  await mkdir(dir, { recursive: true })
  const file = join(dir, SKILL_FILE)
  await writeFile(`${file}.tmp`, formatSkill(skill), 'utf8')
  await rename(`${file}.tmp`, file)
  return dir
}

/** 删除一个外置 skill 目录；不存在时静默成功。 */
export async function removeUserSkill(name: string, owner: SkillOwner): Promise<void> {
  await rm(skillDir(owner, name), { recursive: true, force: true })
}

// —— 目录与解析 ——

/** 归属 + 名字 → skill 目录：'shared' 落共享区，其余按 agentId 分区。 */
function skillDir(owner: SkillOwner, name: string): string {
  return owner === 'shared'
    ? join(APP_PATHS.sharedSkillsDir, name)
    : join(APP_PATHS.agentSkillsDir, owner, name)
}

/** 读取某个归属区下的全部 skill。 */
async function readSkillsIn(owner: SkillOwner, rootDir: string): Promise<OwnedSkill[]> {
  const owned: OwnedSkill[] = []
  for (const name of await listDirs(rootDir)) {
    try {
      const skill = parseSkill(await readFile(join(rootDir, name, SKILL_FILE), 'utf8'))
      // 目录名是删除/更新的定位依据，与 name 不一致时拒绝加载，避免改错目标。
      if (skill.name !== name) {
        console.warn(`[skills] 目录名与 skill 名不一致，已忽略：${join(rootDir, name)}`)
        continue
      }
      owned.push({ skill, owner })
    } catch (error) {
      console.warn(`[skills] 跳过无法解析的 skill ${join(rootDir, name)}：`, error)
    }
  }
  return owned
}

/** 列出目录下的子目录；目录不存在 = 该区域还没有 skill。 */
async function listDirs(rootDir: string): Promise<string[]> {
  try {
    const entries = await readdir(rootDir, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return []
  }
}
