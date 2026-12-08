/**
 * 项目域错误。
 *
 * 全部继承 Http200Error：都是「请求处理完了，只是结果否定」（id 不存在、默认项目受保护、
 * 目录不可用），应以 HTTP 200 + errCode 回给 UI，而不是落进 500 公共通道。
 */

import { Http200Error } from '@pkg/errors'

/** 404 — 项目不存在（id 未被分配或已被删除）。 */
export class ProjectNotFoundError extends Http200Error {
  constructor(id: string) {
    super(`项目不存在：${id}`, 404)
    this.name = 'ProjectNotFoundError'
  }
}

/** 400 — 默认项目由系统托管，不允许重命名或删除。 */
export class DefaultProjectProtectedError extends Http200Error {
  constructor(action: '重命名' | '删除') {
    super(`默认项目不可${action}`, 400)
    this.name = 'DefaultProjectProtectedError'
  }
}

/** 400 — 项目名称为空。 */
export class ProjectNameInvalidError extends Http200Error {
  constructor() {
    super('项目名称不能为空', 400)
    this.name = 'ProjectNameInvalidError'
  }
}

/** 400 — 项目目录不可用（为空、非绝对路径或不是已存在的目录）。 */
export class ProjectDirInvalidError extends Http200Error {
  constructor(detail: string) {
    super(`项目目录不可用：${detail}`, 400)
    this.name = 'ProjectDirInvalidError'
  }
}
