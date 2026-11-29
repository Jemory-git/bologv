/**
 * 会话域错误。
 *
 * 按两轴归属划分：
 *   - 业务错误继承 Http200Error（请求参数非法）——HTTP 200 envelope，调用点就近处理。
 *   - 系统性错误继承 SystemError（持久化失败、会话被占用）——真实 HTTP 5xx，传输层统一处理。
 */

import { Http200Error, SystemError } from '@pkg/errors'

/**
 * 持久化失败（磁盘满 / 权限 / IO）：系统性错误 → HTTP 500。
 * errCode 固定 500，UI 据此展示「会话保存失败」常驻告警；
 * code 保留原始 OS 错误码（ENOSPC / EACCES / EBUSY …）供诊断。
 */
export class StorageError extends SystemError {
  readonly code: string

  constructor(message: string, code: string) {
    super(message, 500, 500)
    this.name = 'StorageError'
    this.code = code
  }
}

/**
 * 会话被另一个进程占用（写者锁冲突）：系统性错误 → HTTP 503。
 * 通常来自上一个持有者未正常退出；提示用户删除锁文件或结束占用进程后重试。
 */
export class SessionLockedError extends SystemError {
  readonly code = 'ELOCKED'

  constructor(sessionId: string, lockPath: string) {
    super(`会话「${sessionId}」正被另一个进程占用（锁文件：${lockPath}）`, 503, 503)
    this.name = 'SessionLockedError'
  }
}

/**
 * 会话标识非法（格式不符或为空）——业务错误 HTTP 400。
 * 正常由路由层在校验阶段拦截为 ValidationError；此处确保绕过路由时
 * 文件系统操作也不会越界。
 */
export class InvalidSessionIdError extends Http200Error {
  constructor(id: unknown) {
    const shown = typeof id === 'string' ? id.slice(0, 32) : String(id)
    super(`无效的会话标识：${shown}`, 400)
    this.name = 'InvalidSessionIdError'
  }
}
