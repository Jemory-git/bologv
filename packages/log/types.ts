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

/** 日志服务：唯一对外的能力入口。 */
export interface LogService {
  /** 取某个作用域的句柄；同名多次获取得到等价句柄，不共享可变状态。 */
  logger(name: string): ScopedLog
}

export const LOG_SERVICE_NAME = 'log'
