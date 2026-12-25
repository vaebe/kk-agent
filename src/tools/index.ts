import { ToolRegistry } from './registry'
import { allTools } from './all'
import { mcpClient, githubMcpTransport } from './mcp'


export const initToolRegistry = async () => {
  const registry = new ToolRegistry();
  registry.register(...allTools);
  await registry.registerMCPServer('github', mcpClient, githubMcpTransport);

  console.log(`\n已注册 ${registry.getAll().length} 个工具：`);
  for (const tool of registry.getAll()) {
    const isMCP = tool.name.startsWith('mcp__');
    const flags = [
      isMCP ? 'MCP' : '内置',
      tool.isConcurrencySafe ? '可并发' : '串行',
    ].join(', ');
    console.log(`  - ${tool.name}（${flags}）`);
  }

  return registry
}