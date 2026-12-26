# 05 · 用 MCP 接入 GitHub

这节课，我们用 **MCP 把 GitHub 的工具接进助手**。接好以后，在终端里就能查到一个仓库还有哪些问题没解决。

```text
你：帮我看看 vercel/ai 仓库有哪些还没关闭的 Issue。
```

GitHub 上的项目可以用 Issue 记录问题和需求。这里的 `vercel` 是仓库所有者，`ai` 是仓库名。要回答这个问题，助手得拿到这个仓库的 Issue 列表，再看哪些记录的状态是 `open`。

现在，助手会读本地文件、搜代码、执行命令。可即使你已经把这个仓库下载到了电脑上，翻遍项目目录，通常也找不到 GitHub 上最新的 Issue 列表。上节课的网页搜索能找到一些讨论，搜索结果里还写着“待解决”的问题，今天可能已经关了。

我们可以像第 4 课那样，自己写个 `list_github_issues` 工具。在参数里声明仓库所有者和仓库名，在 `execute` 里带上访问凭证请求 GitHub API，再把结果交给模型。

这就能解决眼前的问题。接着你想看别人提交的代码改动、搜仓库、读远程文件，又得为每个操作查接口、写参数、处理错误。以后要接别的平台，还得再学一套接口。

已经有人把这些 GitHub 操作写成了一组工具。只要助手能问对方“你提供哪些工具”，再把拿到的清单接进已有的注册表，下次接入另一个遵守同样约定的服务，就能复用这段代码。

## 先看看对方能给我们什么

这套约定叫 **MCP**，全称是 Model Context Protocol，中文叫模型上下文协议。提供工具的程序叫 MCP 服务端。我们在助手里写一个 MCP 客户端，负责向它发请求、收结果。

假设客户端已经连上了 GitHub MCP 服务端。我们发出 `tools/list`，请它列出可用工具。下面是返回清单中一项的简化版本。

```json
{
  "name": "list_issues",
  "description": "列出 GitHub 仓库里的 Issue",
  "inputSchema": {
    "type": "object",
    "properties": {
      "owner": { "type": "string" },
      "repo": { "type": "string" }
    },
    "required": ["owner", "repo"]
  }
}
```

读到 `required` 这一行，就知道两个参数都得填。把开头的 `vercel/ai` 拆开，正好得到 `{ "owner": "vercel", "repo": "ai" }`。

再和我们自己写过的工具对照一下。名字和用途都有了，`inputSchema` 也用了熟悉的 JSON Schema 格式，直接放进注册表的 `parameters` 就行。还缺一个 `execute`。

为什么对方没把这个函数一起发过来？因为**真正访问 GitHub 的代码留在服务端运行**。我们只要在 `execute` 里告诉它“请调用 `list_issues`，参数是这两个”，再把结果带回来。这个操作叫 `tools/call`。

这里有两次“列出”，很容易混淆。启动助手时，`tools/list` 列出的是工具，其中有一件叫 `list_issues`。等你提问后，调用这件工具，才会列出仓库里的 Issue。

## 两个程序怎样传递消息

这次我们让 Node.js 在本机启动 GitHub MCP 服务端。它是一个独立运行的子进程。向它的标准输入 `stdin` 写一行，它就能收到请求。从它的标准输出 `stdout` 读一行，就能拿到它发回的消息。这种连接方式叫 **stdio**。

```text
助手里的 MCP 客户端  ──写入子进程的 stdin──→  GitHub MCP 服务端
                    ←──读取子进程的 stdout──          │
                                                     ↓
                                                 GitHub API
```

服务端也可以部署在远处，通过 Streamable HTTP 收发消息。这里先用本地进程，把每一行传的内容看清楚。

MCP 用 **JSON-RPC 2.0** 表达“请另一个程序执行某个操作”。例如，我们发出的工具清单请求长这样。

```json
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
```

`method` 是要执行的操作，`params` 是操作需要的参数。服务端回复时，会带上同一个 `id`，把清单放进 `result.tools`。

为什么还要编号？假设你同时查两个仓库，给第一个请求分配了 7，第二个分配了 8。第二个仓库先查完了。要是把第一条收到的回复交给第一个请求，两个仓库的结果就弄反了。

我们可以用一个 `Map` 记住每个编号的回复应该交给谁。

| 发生的事 | 还在等待的请求 | 此时交付的结果 |
|---|---|---|
| 发出 7，随后发出 8 | 7、8 | 暂时没有 |
| 收到 `id: 8` | 7 | 第二个仓库的结果 |
| 收到 `id: 7` | 无 | 第一个仓库的结果 |

## 写出能等待回复的 send

希望调用者只用写 `await send('tools/list')`。为此，`send` 可以先返回一个 Promise，把“收到回复后该做什么”存到 `pending` 里。另一个地方一直在读服务端的输出，收到哪一条，就按编号取出对应的函数执行。

下面把这两段代码放在一起。传进来的 `command` 和 `args` 分别是启动服务端的命令和参数。

```ts
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

type Reply = { id: number; result?: unknown; error?: { message: string } }

function openChannel(command: string, args: string[], env: NodeJS.ProcessEnv) {
  const server = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: server.stdout })
  const pending = new Map<number, (reply: Reply) => void>()

  lines.on('line', line => {
    const reply: Reply = JSON.parse(line)
    const finish = pending.get(reply.id)
    if (!finish) return
    pending.delete(reply.id)
    finish(reply)
  })

  let nextId = 0
  function send<T>(method: string, params: object = {}) {
    const id = ++nextId
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(method + ' 等待超时'))
      }, 15_000)

      pending.set(id, reply => {
        clearTimeout(timer)
        if (reply.error) reject(new Error(reply.error.message))
        else resolve(reply.result as T)
      })

      const request = { jsonrpc: '2.0', id, method, params }
      server.stdin.write(JSON.stringify(request) + '\n')
    })
  }

  function notify(method: string) {
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n')
  }

  function close() {
    lines.close()
    server.kill()
  }

  return { send, notify, close }
}
```

第一课用 `readline` 等你在终端里按回车。这里它等的是子进程发来的换行符 `\n`。请求也要以换行结尾，否则另一边可能还在等这一行写完。

顺着编号 8 走一遍。发出请求前，`pending.set(8, …)` 已经记下了如何结束这次等待。回复到达时，`finish(reply)` 会取消计时器，再用 `resolve` 把结果交给等待 8 的 `await`。如果服务端一直没回，15 秒后就会移除这一项并报错。迟到的回复找不到对应函数，会被忽略。

## 连上服务，把清单和调用分开

两个程序刚见面时，还要先确认协议版本和各自支持的能力。客户端发 `initialize`，等服务端回答，再发 `notifications/initialized` 告诉它“我准备好了”。后者是一条通知，不需要回复，所以用刚才没有编号的 `notify`。

下面把这些消息整理成客户端的四个方法。示例用 `npx` 启动一个提供 GitHub 工具的服务端，访问凭证从环境变量传给子进程。

```ts
type RemoteTool = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

function createGitHubClient(token: string) {
  const { send, notify, close } = openChannel(
    'npx', ['-y', '@modelcontextprotocol/server-github'],
    { PATH: process.env.PATH, GITHUB_PERSONAL_ACCESS_TOKEN: token },
  )

  return {
    async connect() {
      await send('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'mini-agent', version: '1.0.0' },
      })
      notify('notifications/initialized')
    },
    async listTools() {
      const result = await send<{ tools: RemoteTool[] }>('tools/list')
      return result.tools
    },
    async callTool(name: string, input: Record<string, unknown>) {
      type Output = { content: { type: string; text?: string }[]; isError?: boolean }
      const result = await send<Output>('tools/call', { name, arguments: input })
      const text = result.content.filter(c => c.type === 'text').map(c => c.text).join('\n')
      if (result.isError) throw new Error(text)
      return text
    },
    close,
  }
}
```

注意同一个 `send<T>` 在这里用了两次不同的返回类型。`listTools()` 要取出工具数组，告诉 TypeScript 结果里有 `tools`。`callTool()` 要取出执行结果中的文字，就用 `Output` 描述 `content` 里的各个段落。服务端可能分几段返回内容，所以上面把文字段落用换行拼起来。这样，原来接收字符串的工具执行逻辑就能继续用了。

这段手写代码用来观察消息往返，只演示双方版本相容、服务端正常启动并按行返回 JSON 的情况。实际使用时可以让 `@modelcontextprotocol/sdk` 的 `StdioClientTransport` 接管子进程和读写，让 `Client` 处理版本协商、请求配对和连接异常。它的 `listTools()` 返回包含 `tools` 的对象，`callTool({ name, arguments: input })` 返回包含 `content` 的对象，取出上面用到的部分即可。

## 把外部工具交给原来的 Agent Loop

如果 GitHub 和团队的工单系统都提供 `list_issues`，直接用这个名字注册，模型怎么区分它们？给本地名字加上服务名就好，例如 `mcp__github__list_issues` 和 `mcp__team__list_issues`。发回 GitHub 服务端时还得用原名，它只认识 `list_issues`。

下面用已经有的 `registry` 注册工具。为便于演示，只给明确知道用途的三个查询工具开启只读和并发标记。

```ts
async function registerMCPServer(serverName: string, client: ReturnType<typeof createGitHubClient>) {
  await client.connect()
  const tools = await client.listTools()

  for (const remote of tools) {
    const name = `mcp__${serverName}__${remote.name}`
    if (registry.get(name)) continue

    const readOnly = serverName === 'github' &&
      ['list_issues', 'search_repositories', 'get_file_contents'].includes(remote.name)
    registry.register({
      name,
      description: remote.description,
      parameters: remote.inputSchema,
      isReadOnly: readOnly,
      isConcurrencySafe: readOnly,
      maxResultChars: 3000,
      execute: input => client.callTool(remote.name, input),
    })
  }
}
```

注意最后一行。注册时只是把函数存下来，循环结束后，这个函数仍然记得自己的 `client` 和 `remote.name`。这就是 JavaScript 里的闭包。等模型点名要用某个工具，Agent Loop 像以前一样调用它的 `execute`，自然就找到了正确的服务端。原来对工具结果的长度限制也照常生效。

## 再问一次 vercel/ai 的问题

本机有访问凭证时，可以用 `createGitHubClient(token)` 建立客户端，启动对话前执行 `await registerMCPServer('github', client)`，退出时调用 `client.close()` 关掉子进程。能取得工具清单，只说明两边已经连通。某个私有仓库能不能读，还取决于凭证的权限。

没配 `GITHUB_PERSONAL_ACCESS_TOKEN`、运行环境无法启动子进程，或者连接失败时，练习可以换用一个模拟客户端。它也提供这四个方法，只是 `connect` 和 `close` 无需操作，`listTools` 返回预先写好的清单，`callTool` 按工具名返回样例数据。注册和调用的代码都能照用。终端要明确标出模拟模式，以免把练习数据当成仓库现状。

假设这份清单有列出 Issue、搜索仓库、读取远程文件三个工具。加上原来的 9 个内置工具，注册表里就有了 12 个。下面跟着其中一个走完一轮。

```text
[模拟 GitHub 数据]
你：帮我看看 vercel/ai 仓库有哪些还没关闭的 Issue。

第一次请求模型
  模型选择 mcp__github__list_issues，填入 {"owner":"vercel","repo":"ai"}
  execute 调用 client.callTool("list_issues", { owner: "vercel", repo: "ai" })
  工具返回 #42 支持 MCP 协议接入          open
           #41 循环检测阈值可配置化      open
           #39 Token 预算用完后的优雅降级 closed

第二次请求模型
  AI：还有两条没关闭，分别是 #42 支持 MCP 协议接入、#41 循环检测阈值可配置化。
```

换成真正的客户端，`client.callTool` 会写出下面这条消息。前面的初始化和获取清单分别用掉了编号 1 和 2。

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_issues","arguments":{"owner":"vercel","repo":"ai"}}}
```

这是一次工具调用，却请求了两次模型。第一次模型只知道该查什么。Agent Loop 把调用和结果放进 `messages` 后，第二次模型才看得到三条记录，能从中挑出两条 `open` 的回答你。

接入变得容易以后，新的麻烦也来了。假设这次只启用第 4、4b 课的 9 个内置工具，再连上一个提供 26 个工具的 GitHub 服务端，就有了 35 个。按原来的写法，哪怕你下一句只想读本地的 README，每次请求也会把这 35 份工具说明和参数全部发给模型。下一课就来看看哪些可以等到用时再发。

---

上一课 [04d 互联网搜索与网页读取](04d-互联网搜索与网页读取.md) · 下一课 [06 ToolSearch 与延迟加载](06-工具搜索与延迟加载.md)
