import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { version, name } from '../../../package.json'

const mcpClient = new Client({
  name,
  version: version,
})

const githubMcpTransport = new StreamableHTTPClientTransport(
  new URL('https://api.githubcopilot.com/mcp/'),
  {
    requestInit: {
      headers: {
        Authorization: `Bearer ${process.env.GITHUB_PERSONAL_ACCESS_TOKEN}`,
        'X-MCP-Readonly': 'true',
        'X-MCP-Toolsets': 'repos,issues,pull_requests',
      },
    },
  },
)

export {
  mcpClient,
  githubMcpTransport
}