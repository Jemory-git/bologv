/**
 * 时长文案：把毫秒格式化为「320ms / 12.3s / 1m 5s」。
 *
 * 运行总时长（AssistantTurn）与单次工具耗时（ToolCallRow / ChildSessionBlock）共用一份，
 * 避免多处各写一套导致口径漂移。负值按 0 处理，防止时钟回拨或未预期的逆序时间戳。
 */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, ms) / 1000
  if (totalSeconds < 1) return `${Math.round(totalSeconds * 1000)}ms`
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`
  const rounded = Math.round(totalSeconds)
  return `${Math.floor(rounded / 60)}m ${rounded % 60}s`
}
