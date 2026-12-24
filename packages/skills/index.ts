/**
 * skills 包入口：解析原语（parse.ts）、运行时目录装配（catalog.ts）与服务提供（plugin.ts）。
 *
 * 本包纯函数、不碰文件系统，也不持有任何具体 skill 内容：
 * skill 源文本与三个外置读写器均由组合根注入，具体 .md 归 agent 域。
 */

export * from './types.ts'
export * from './errors.ts'
export * from './parse.ts'
export * from './catalog.ts'
export * from './plugin.ts'
