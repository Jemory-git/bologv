/**
 * 日志能力契约：一个「按作用域取句柄」的最小写入接口。
 *
 * 只定义「怎么写一行日志」，不定义写到哪（文件 / 控制台 / 内存由实现决定），
 * 于是纯模块（如 packages/http）可以把它当普通依赖注入，而不必认识 Cordis 或文件系统。
 *
 * 纯类型 + 常量，不得引入 node-only 模块：这份文件会被主进程与工具层共同引用。
 */

// —— 级别 ——

/** 由轻到重；实现按下限过滤，调用方不必自己判断是否该记。 */
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

// —— 记录 ——

/** 结构化附加信息；值必须可 JSON 序列化，序列化失败由实现兜底。 */
export type LogData = Record<string, unknown>

/**
 * 某个作用域的写入句柄：作用域在获取时绑定，之后每个调用点不再重复传。
 * 作用域就是「哪个模块/检查点」，便于在日志里按来源聚合筛选。
 */
export interface ScopedLog {
  debug(message: string, data?: LogData): void
  info(message: string, data?: LogData): void
  warn(message: string, data?: LogData): void
  error(message: string, data?: LogData): void
}

/**
 * 一次模型调用的两路日志句柄，按会话归文件，职责分离：
 *   - http  → fetch 层消费，写 <sessionDir>/http.log：method / url / 耗时 / 20 字符预览
 *   - model → 分发器消费，写 <sessionDir>/model.log：请求 body 与解码结果（base64 折叠）
 *
 * 两路都随会话实例生命周期关闭；日志插件缺失时由调用方填 no-op 句柄，模型调用照常进行。
 */
export interface ModelCallLogs {
  http: ScopedLog
  model: ScopedLog
}

/** 日志服务：唯一对外的能力入口。 */
export interface LogService {
  /** 取某个作用域的句柄，写到全局 app.log；同名多次获取得到等价句柄，不共享可变状态。 */
  logger(name: string): ScopedLog
  /**
   * 取写到指定文件的句柄；同一文件复用同一写流（惰性打开），作用域在获取时绑定。
   * 用于会话级日志——模型调用按 session 归文件，不进全局 app.log。
   */
  fileLogger(filePath: string, name: string): ScopedLog
  /**
   * 关闭指定文件的写流并移出缓存；未打开时为 no-op。
   * 会话实例销毁 / 删除 / 应用退出前必须调用，否则 Windows 删目录会被占用句柄挡住。
   */
  close(filePath: string): Promise<void>
}

export const LOG_SERVICE_NAME = 'log'
