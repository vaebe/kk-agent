import type { KnowledgeBase } from '../rag/knowledge-base'
import { createRagTools } from './rag-tools'
import type { MemoryStore } from '../memory/store'
import { createMemoryTool } from './memory-tools'
import { type ToolDefinition, ToolRegistry } from './registry'
import { readFileTool, writeFileTool, listDirectoryTool, editFileTool } from './file-tools'
import { globTool, grepTool, webSearchTool, fetchUrlTool } from './search-tools'
import { bashTool } from './shell-tools'
import { weatherTool, calculatorTool, startPreviewTool } from './utility-tools'
import { mcpClient, githubMcpTransport } from './mcp-client'

export const allTools: ToolDefinition[] = [
  weatherTool,
  calculatorTool,
  readFileTool,
  writeFileTool,
  listDirectoryTool,
  editFileTool,
  globTool,
  grepTool,
  bashTool,
  webSearchTool,
  fetchUrlTool,
  startPreviewTool,
];

const registry = new ToolRegistry();

const toolSearchTool: ToolDefinition = {
  name: 'tool_search',
  description: '获取延迟工具的完整定义。传入工具名（从系统提示的延迟工具列表中选取），返回该工具的完整参数 Schema',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '工具名，如 "mcp__github__list_issues"。支持逗号分隔多个工具名' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  isConcurrencySafe: true,
  isReadOnly: true,
  execute: async ({ query }: { query: string }) => {
    const results = registry.searchTools(query);
    if (results.length === 0) return `没有找到匹配 "${query}" 的工具`;
    return results.map(t => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));
  },
};

registry.register(toolSearchTool);

export const initToolRegistry = async (memoryStore: MemoryStore, kb: KnowledgeBase) => {
  registry.register(...allTools, createMemoryTool(memoryStore), ...createRagTools(kb));
  await registry.registerMCPServer('github', mcpClient, githubMcpTransport);
  return registry;
}

// 插件也会注册工具，等启动时的插件全部加载完再统计。
export function printToolStats() {
  const allCount = registry.getAll().length;
  const activeTools = registry.getActiveTools();
  const estimate = registry.countTokenEstimate();

  console.log(`\n=== 工具统计 ===`);
  console.log(`  全部工具: ${allCount} 个`);
  console.log(`  活跃工具: ${activeTools.length} 个（非延迟）`);
  console.log(`  延迟工具: ${allCount - activeTools.length} 个`);
  console.log(`  Token 估算: ~${estimate.active} (活跃) + ~${estimate.deferred} (延迟)`);
}
