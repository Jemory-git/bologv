/**
 * 会话 id 的身份契约。
 *
 * sessionId 是外部不可信输入（来自 HTTP 路由参数 / 请求体），
 * 它会被直接拼进文件系统路径（join(sessionsRoot, id)），
 * 因此必须在信任边界校验格式，杜绝路径穿越。
 *
 * 格式：conv-{timestamp36}-{rand6}，白名单正则只允许小写字母数字与连字符，
 * `../` 与绝对路径片段天然不匹配。
 */

import { InvalidSessionIdError } from './errors.ts'

/** 合法会话目录名：conv- 开头 + 小写字母数字连字符段 + 6 位随机后缀。 */
export const SESSION_ID_PATTERN = /^conv-[a-z0-9]+-[a-z0-9]{6}$/

/** 类型守卫：值是否为合法会话 id。 */
export function isValidSessionId(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID_PATTERN.test(id)
}

/**
 * 域内防御断言：非法 id 直接抛错。
 * 正常路径由路由层在校验阶段拦截；这里是 session 门面的最后一道防线，
 * 确保即使绕过路由，文件系统操作也不会越界。
 */
export function assertSessionId(id: unknown): asserts id is string {
  if (!isValidSessionId(id)) throw new InvalidSessionIdError(id)
}
