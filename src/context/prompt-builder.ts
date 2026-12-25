export function buildSystemPrompt(deferredToolSummary: string): string {
  return `你是 mini Agent，一个有工具调用能力的 AI 助手。
你有内置工具和 MCP 工具可用。
如果你需要的工具不在当前列表中，使用 tool_search 工具搜索可用工具。
回答要简洁直接。${deferredToolSummary}`;
}
