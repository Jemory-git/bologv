/**
 * skills 包入口：解析原语（parse.ts）、运行时目录装配（manager.ts）与服务提供（plugin.ts）。
 *
 * 本包纯函数、不碰文件系统，也不持有任何具体技能内容：
 * 技能源文本与外置读取器均由组合根注入，具体 .md 归 agent 域。
 */

export * from './types.ts'
export * from './parse.ts'
export * from './manager.ts'
export * from './plugin.ts'
