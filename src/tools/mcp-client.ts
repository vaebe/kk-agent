import {
  Client,
  StreamableHTTPClientTransport,
  type Transport,
} from '@modelcontextprotocol/client';
import { version, name } from '../../package.json';
import type { Log } from '../log';
import type { ToolRegistry } from './registry';

type CreateServer = () => { client: Client; transport: Transport };

function github() {
  const token = process.env.GITHUB_PERSONAL_ACCESS_TOKEN;
  if (!token) throw new Error('未配置 GITHUB_PERSONAL_ACCESS_TOKEN');
  const transport = new StreamableHTTPClientTransport(
    new URL('https://api.githubcopilot.com/mcp/'),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-MCP-Readonly': 'true',
          'X-MCP-Toolsets': 'repos,issues,pull_requests',
        },
      },
    },
  );
  return { client: new Client({ name, version }), transport };
}

export function startMcp(
  registry: ToolRegistry,
  log: Log,
  signal: AbortSignal,
  progress: (completed: number, total: number) => void,
  servers: Record<string, CreateServer> = { github },
) {
  const entries = Object.entries(servers);
  let completed = 0;
  progress(completed, entries.length);
  for (const [server, create] of entries) {
    void connect(server, create);
  }

  async function connect(server: string, create: CreateServer) {
    try {
      const { client, transport } = create();
      await registry.registerMCPServer(server, client, transport, signal);
    } catch (error) {
      if (!signal.aborted) log(`MCP ${server} 初始化失败`, error);
    } finally {
      if (!signal.aborted) progress(++completed, entries.length);
    }
  }
}
