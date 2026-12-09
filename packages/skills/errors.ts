/**
 * skill 写入的可预期失败。
 *
 * 用专用类型而不是裸 Error：HTTP 层要映射状态码，工具层要拿到可读文案，
 * 两边都不该靠匹配字符串。放在 skill 域内，不引入跨包依赖。
 */

/** 新建时名字已被占用（内置或外置）。 */
export class SkillExistsError extends Error {
  constructor(name: string) {
    super(`已存在同名 skill：${name}`)
    this.name = 'SkillExistsError'
  }
}

/** 目标 skill 不存在。 */
export class SkillNotFoundError extends Error {
  constructor(name: string) {
    super(`skill 不存在：${name}`)
    this.name = 'SkillNotFoundError'
  }
}

/** 目标 skill 是内置的，只读。 */
export class SkillReadonlyError extends Error {
  constructor(name: string) {
    super(`内置 skill 不可修改：${name}`)
    this.name = 'SkillReadonlyError'
  }
}
