// 一轮对话只描述发生了什么。终端可以刷新同一行，飞书只取最终正文。
export type AgentEvent =
  | { type: 'step'; step: number }
  | { type: 'text'; text: string }
  | { type: 'tool-start'; id: string; name: string; input: unknown }
  | { type: 'tool-end'; id: string; output: unknown; failed: boolean }
  | { type: 'retry'; attempt: number; delay: number }
  | { type: 'usage'; used: number; limit: number; cached: number; cost?: number | null }
  | { type: 'notice'; text: string };

export interface TurnOptions {
  emit?: (event: AgentEvent) => void;
  signal?: AbortSignal;
}
