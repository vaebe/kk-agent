# mini-agent

一个用 TypeScript 和 AI SDK 实现的命令行 AI 助手。你可以让它读代码、修改文件、运行命令，或生成一个能在浏览器里预览的 React 页面。终端会显示模型调用了什么工具、传了哪些参数，以及工具返回了什么。

> **运行前请注意**：本地工具可以直接覆盖文件和执行 Shell 命令，执行前不会逐次询问。文件访问范围也不限于仓库目录。建议先在隔离环境中试用，避免让工具读取密钥或其他敏感文件。工具结果可能发给模型服务，并保存在本地会话中。

[课程复习笔记](docs/course/README.md) · 从终端对话讲到技能、插件和飞书通道。

## 快速开始

### 1. 安装依赖

以下命令使用 Node.js 26 和项目指定的 pnpm 12.16.1。已有仓库的用户可以直接在项目根目录执行最后两行。

```bash
git clone https://github.com/vaebe/mini-agent.git
cd mini-agent
pnpm install
cp -n .env.example .env
```

### 2. 配置服务

打开根目录的 `.env`，填写模型配置。如需使用 GitHub 工具，再填写 GitHub 令牌。以下值均为占位示例。

```dotenv
OPEN_AI_BASE_URL=https://your-provider.example/v1
OPEN_AI_API_KEY=your-model-api-key
OPEN_AI_MODEL=qwen4-max
GITHUB_PERSONAL_ACCESS_TOKEN=your-github-token
```

- **模型服务**需要支持 OpenAI 兼容的 Chat Completions、流式输出和工具调用。请确认地址属于你信任的服务商，且与密钥匹配。启动前必须设置 `OPEN_AI_MODEL`，请填写服务商支持的模型名。
- **GitHub 令牌**用于连接 [GitHub MCP 服务](src/tools/mcp-client.ts)。输入框上方会显示后台初始化进度，期间可以发消息、使用内置工具。初始化完成后进度自动消失，后续消息即可使用已连接的工具。缺少令牌或连接失败时会显示提示，仍可继续对话。客户端请求只读访问仓库、Issue 和 Pull Request，建议仅授予所需仓库的读取权限。
- **网页搜索和抓取**使用 Keenable。如需配置该服务的密钥，在 `.env` 中另加一行 `KEENABLE_AI=你的密钥`。

### 3. 试一次工具调用

```bash
pnpm start
```

看到 Mini Agent 输入框后，输入下面这句话，按回车发送。

> 请用 read_file 读取 package.json，告诉我 pnpm start 和 pnpm dev 有什么区别。只读文件，不执行命令。

模型回复会逐段显示。连续成功的文件读取和本地搜索会合并为一条摘要，修改文件、执行命令和失败操作单独显示。按 `Ctrl+O` 可以展开参数和返回内容，工具本身的长度限制仍然生效。

## 终端操作

交互终端默认使用 [Pi TUI](https://github.com/badlogic/pi-mono/tree/main/packages/tui)，保留终端原生滚动和复制。新会话的欢迎卡片展示模型和工作目录，恢复时直接显示聊天记录。先输入 `/` 试试命令菜单，或输入 `/help` 查看完整列表。

[深浅主题与交互示例](docs/design/tui-visual.md)展示了输入区、工具摘要和窄屏布局。支持背景色查询的终端会自动适配深浅配色，支持主题变化通知时还能同步切换。无法获取底色时使用分隔线。设置 `NO_COLOR=1` 可关闭配色。

| 按键 | 操作 |
| --- | --- |
| Enter | 发送消息，空白输入会忽略。命令菜单打开时执行选中命令。从缩写选中 `/dream` 时第一次只补全，第二次才执行 |
| Ctrl+J 或 Shift+Enter | 换行，部分终端只能识别 Ctrl+J |
| ↑ / ↓ | 选择菜单项，或在输入框首尾翻看历史 |
| Tab | 补全命令、子命令和参数。例如输入 `/plugin unload su` 后按 Tab 可补全已加载的 `supabase` |
| @ | 查找项目文件并插入路径，遵循 .gitignore，不会自动读取正文 |
| Esc | 关闭补全菜单，或取消当前终端对话 |
| Ctrl+O | 展开或折叠当前屏幕上的工具详情 |
| Ctrl+L | 空闲时清理对话显示，保留会话和存档 |
| Ctrl+C | 执行中请求取消，空闲时清空草稿，草稿为空时退出 |

提交缺参数的命令或未知的单段命令时，程序会在本地提示用法或报错。以 `/tmp` 这类路径开头的提问请写成“查看 /tmp”。更长的路径如 `/Users/vae/project` 可以直接提问。详见[命令系统设计](docs/design/command-registry.md)。

输入 `exit` 或 `/exit` 也可以退出。取消会中断模型请求、摘要请求和重试等待，并通知支持取消的工具。已经执行的操作不会回滚，部分工具和子进程可能继续运行。开始执行的用户提问已保存，失败或取消时不会把半截回复当成完整答案存档。

需要逐行查看输出时使用 `pnpm start --plain`。管道、重定向和 `TERM=dumb` 自动使用文本模式，保留空回车退出。

## 继续上次对话

| 命令 | 启动时的行为 |
| --- | --- |
| `pnpm start` | 从空上下文开始 |
| `pnpm dev` | 从空上下文开始，监听源码变化 |
| `pnpm run continue` | 加载已有历史，找不到历史文件时从空上下文开始。TUI 回显最近 20 条记录中的用户文本和助手正文 |

**三个命令都会追加写入同一个文件** `.sessions/default.jsonl`。例如，先后运行两次 `pnpm start`，第二次对话看不到第一次的消息，但之后运行 `pnpm run continue` 会读到两次的记录。要彻底分开两段对话，请先退出程序，再把这个文件移走备份。

恢复会话会保留消息原来的写入时间。启动时不会调用模型做摘要。收到问题后，每次请求模型前（包括工具返回后的下一步），[Conversation](src/context/conversation.ts) 都会检查本次要发送的内容。

1. 超长工具输出保留首尾，总量超出预算时优先清理较早的结果。工具注册时设置的单条上限依然有效。
2. 成功的工具结果满 5 分钟后，长内容只留首尾各 500 个字符。满 10 分钟后用过期提示代替。保留工具调用 ID、审批和已识别的失败信息。
3. 估算占用仍达到 75% 时，先在本地清理较早的可清理工具结果。如果仍达到 75% 且有可压缩的旧对话，再请求模型生成摘要，可能产生费用。估算仍达到窗口上限时停止本步。

可在 `.env` 中设置 `CONTEXT_WINDOW`，单位为 token，默认 200000，请按实际模型调整。它限制单次请求的上下文，和跨轮累计的 500000 token 预算分开计算。程序用接口返回的输入用量校准估算，新增内容按字符粗估，中文或多媒体内容可能有较大误差。

清理、摘要只影响内存。每步成功后，模型回复和工具执行阶段返回的结果都会追加到会话文件。重启后可能重新生成摘要。

### 跨会话记忆

在同一个项目目录里重新运行 `pnpm start`，即使不加 `--continue`，Agent 也能读取之前保存的长期记忆。可以按下面的顺序试一次。

1. 输入「请用 memory 工具记住我的讲解偏好，先给一个 TypeScript 示例，再解释原理」。
2. 看到工具保存成功后，输入 `/memory` 查看名称、摘要和文件名，或用 `/memory search TypeScript` 搜索。
3. 输入 `exit` 退出，重新运行 `pnpm start`，问「请读取我之前保存的讲解偏好」。
4. 需要删除时，可以说「请用 memory 工具删除刚才保存的讲解偏好」，再用 `/memory` 检查。

[记忆存储](src/memory/store.ts) 把每条记忆保存为项目下的独立 Markdown 文件，按 `user`（用户偏好）、`feedback`（纠正反馈）、`project`（项目背景）和 `reference`（外部参考）分类。同类型同名保存会更新原条目。启动和增删时会从这些文件重建 `.memory/MEMORY.md`，请勿直接编辑索引。

每轮用户提问前，Agent 会把索引加入系统提示，最多保留 200 行，发送时限制在 4000 字符内。模型可用 [memory 工具](src/tools/memory-tools.ts) 的 `list`、`search`、`read` 查找详情，也能用 `save` 和 `delete` 修改记忆。新索引从下一轮提问起生效。[记忆搜索](src/memory/search.ts) 在本地用 BM25 排序，默认返回最相关的 5 条。关键词出现在名称、摘要、正文里的权重分别是 3、2、1。

记忆以明文保存在 `.memory/`，已加入 Git 忽略列表。索引和模型读取的内容会发送给模型服务，请勿存放密钥。删除记忆不会删除已有会话中的对话和工具记录。

### 第十二课 · 用 RAG 查询项目文档

启动时会自动检查 `docs/` 第一层的 Markdown 文件（`.md`）。仓库里准备了[上下文管理](docs/context.md)和[跨会话记忆](docs/memory.md)两份示例。运行 `pnpm start` 后，逐行尝试以下输入。

```text
/rag
请用 rag_search 查询知识库，什么时候会触发上下文压缩？请注明来源。
/ingest README.md
/rag
请从知识库查找如何配置聊天模型，告诉我对应的环境变量名。
```

- **导入**。命令 `ingest 文件路径` 和模型工具 `rag_ingest` 共用[同一套导入逻辑](src/rag/knowledge-base.ts)。支持项目内非隐藏的 `.md`、`.markdown` 和 `.txt` 文件。按段落和句子切成最多 1024 个字符的片段。内容未变会跳过，更新同一路径时会替换旧片段。启动时同步删除已从 `docs/` 移除的顶层 `.md` 文件，其他手动导入的文档需要再次导入才能更新。
- **检索**。[SQLite 三张表](src/rag/sqlite-store.ts)分别存原文、向量和全文索引。系统提示只带片段数量和部分来源。模型调用 `rag_search` 时才会取回片段。[混合检索](src/rag/search.ts)将向量和 BM25 关键词分数分别归一化，权重为 70% 和 30%，再通过 MMR 降低重复内容的排名，默认返回最多 5 条。

#### 选择向量模型

聊天模型继续使用 `OPEN_AI_MODEL`。在 `.env` 中设置 `EMBEDDING_PROVIDER=ollama` 并重启，文档和查询就会通过本机 `http://127.0.0.1:11434/api/embed` 生成 128 维向量。先用 `ollama list` 确认已安装 `qwen3-embedding:4b`，运行时保持 Ollama 服务开启。输入 `/rag` 可查看实际使用的索引。

| EMBEDDING_PROVIDER | 向量来源 | SQLite 文件 |
|---|---|---|
| `ollama` | 本机 Qwen3-Embedding-4B，支持语义检索 | `.rag/ollama-qwen3-embedding-4b-128.db` |
| `local` | 本地词哈希，适合关键词匹配，无需模型服务 | `.rag/local.db` |
| `dashscope` | [阿里云百炼](https://help.aliyun.com/zh/model-studio/embedding)的 text-embedding-v3，需配置 `DASHSCOPE_API_KEY` | `.rag/text-embedding-v3.db` |

未指定模式时，已有百炼密钥的项目沿用百炼，其余默认使用 Ollama。Ollama 请求失败时不会自动切换到云端。向量在本地生成时无需支付向量 API 费用，检索出的片段仍会随对话发给聊天模型。百炼模式会把导入文档和搜索词发送给百炼，可能单独计费，未计入 `/usage`。

Node.js 26 内置 SQLite 加载 `sqlite-vec` 扩展。不同模型的索引相互隔离，包含明文片段，已加入 Git 忽略列表。切换模式后，启动时会自动同步 `docs/*.md`，其他文档需在新模式中重新导入。

### 第十三课 · 检查和整理记忆

例如，旧记忆里写着认证入口是 `src/legacy/auth.ts`。重构后文件被移走了，这条记忆还会被搜索命中。输入 `/memory` 可以看到带 ⚠️ 的条目，输入 `/lint` 查看[检查结果](src/memory/validator.ts)。这两条命令只在本地查看，不会修改记忆。

| 警告 | 需要核实的内容 |
|---|---|
| `stale_path` | 正文提到的本地文件路径已经找不到了 |
| `never_used` | 长期未读。用户偏好超过 365 天、纠正反馈超过 90 天、项目决策超过 30 天、外部参考超过 14 天才提醒 |
| `duplicate_name` | 多条记忆名称相同，可能需要合并，也可能只是用途不同 |

保存或更新后重新计时，后续只有 `memory read` 会刷新读取时间。搜索、体检和加载索引都不会延长有效期，超期也不会自动删除。

**输入 [`/dream`](src/commands/dream.ts) 会调用聊天模型，可能直接修改或删除记忆。** 模型先用 `memory lint` 查看问题和正文预览，再判断如何处理，最后报告结果。和普通对话一样，这一轮会写入会话，用量计入 `/usage`。整理后可以再输入 `/lint` 核对。程序不会定时执行整理。

### 第十四课 · 用 Skill 审查代码

项目自带一份[代码审查流程](.skills/code-review/SKILL.md)。运行 `pnpm start` 后，可以在终端直接输入 `/code-review 查看 src/rag 的实现`，让助手按流程检查这个模块，并按 P0、P1、P2 列出发现。

| 输入 | 效果 |
|---|---|
| `/skill` 或 `/skill list` | 查看可用技能、适用场景和激活状态 |
| `/skill load code-review` | 激活技能，等下一次提问再使用 |
| `/code-review 查看 src/rag 的实现` | 激活技能并立即请求模型，不带任务也会发起对话 |
| `/skill unload code-review` | 从下一轮系统提示中移除审查流程，保留技能文件和已有聊天记录 |

可以同时激活多个技能。快捷命令执行完仍保持激活，重启后激活列表清空。[加载器](src/skills/loader.ts) 在启动时读取 `.skills/<目录名>/SKILL.md`，未激活时只将名称、简介和适用场景加入系统提示。要添加技能，参照示例新建文件并重启，目录名就是命令名。遇到与内置命令或别名重名的技能，用 `/skill load <名称>` 激活。

### 第十五课 · 加载和卸载插件

启动时会自动加载 [Supabase 示例插件](src/plugins/supabase-plugin.ts)。在终端输入“用 Supabase 查询 users 表中 role=user 的用户，只返回姓名”，助手可以调用 `supabase__query` 查到李四和王五。普通提问会调用聊天模型，下面的插件管理命令只在本地执行。

| 输入 | 效果 |
|---|---|
| `/plugin` 或 `/plugin list` | 查看已加载的插件、工具名和仍可加载的插件 |
| `/plugin unload supabase` | 移除这三个工具，下一轮请求就不再提供它们 |
| `/plugin load supabase` | 重新注册三个工具，无需重启 |

本课使用本地示例数据，模拟插入不会保存。无需填写 Supabase 密钥，同时设置 `SUPABASE_URL` 和 `SUPABASE_KEY` 时仅预览操作，不会连接真实数据库。加载和清理过程见[第 15 课笔记](docs/course/15-插件加载与卸载.md)。

### 第十六课 · 用飞书通道给助手发消息

在飞书自建应用中启用机器人，授予接收消息和发送消息的权限，使用长连接订阅 `im.message.receive_v1`。在本地 `.env` 中配置 `FEISHU_APP_ID` 和 `FEISHU_APP_SECRET`，运行 `pnpm start`。看到「长连接已建立」后，在飞书群里 @机器人提问，回复会发回原会话。

在 Mini Agent 终端输入 `/channel` 或 `/channel list` 查看已登记的通道，输入 `/channel status` 查看当前连接状态。看到 `[feishu] 已连接` 后，可以直接在飞书里搜索机器人名称，打开单聊发送「你好」，确认能收到回复。飞书 SDK 主动建立长连接，无需在本机监听端口。

只在可信范围内启用机器人，飞书用户可以调用和终端相同的工具，包括文件读写和 Shell。会话隔离的范围见[第 16 课笔记](docs/course/16-消息通道与飞书机器人.md)。

### 查看上下文和缓存费用

底栏显示模型、上下文占比和当前可用的按键。窄屏优先保留操作提示。使用 `/usage` 查看估算费用，`/channel status` 查看飞书连接状态。输入 `/context` 查看 16 × 16 的上下文占用图，输入 `/debug` 查看工具统计和提示词管道。对话中可随时输入以下本地命令，命令不会写入会话，也不会调用聊天模型。

| 命令 | 用途 |
|---|---|
| `/rag` | 查看向量模式、片段数和文档来源 |
| `/ingest 文件路径` | 导入或更新一份文档 |
| `/memory` | 列出当前项目的记忆，标记有警告的条目 |
| `/memory search 关键词` | 按 BM25 相关度展示前 5 条记忆和分数 |
| `/lint` | 查看失效路径、长期未读和重名提醒 |
| `/context` | 按字符估算系统提示、记忆索引、工具定义和历史消息的占用，显示离 75% 自动压缩线还有多少空间 |
| `/usage` | 查看本次启动以来的普通输入、缓存读写、输出、命中率、估算费用和节省金额 |
| `/cache off` | 从下一次调用开始按全价模拟费用，仍记录接口报告的命中数 |
| `/cache on` | 恢复按缓存读写单价估算费用 |

可以先聊几轮，输入 `/usage`，再用 `/cache off` 聊一轮并查看费用变化。开关只影响本地估算，不改变服务端的缓存策略或实际账单。接口未提供缓存明细时按零命中估算。上下文图按字符估算各部分，可能和请求前经过接口校准的总量不同。

[价格表](src/usage/tracker.ts) 按每百万 token 的美元单价计费。`deepseek-v4.1-flash-1017` 和 `deepseek-v4.1-flash-1214` 固定采用 [DeepSeek Flash 峰时价](https://api-docs.deepseek.com/quick_start/pricing/)。[qwen4-max](https://www.alibabacloud.com/help/en/model-studio/model-routing)、[glm-5.4](https://www.alibabacloud.com/help/en/model-studio/glm-5-4) 和 [kimi-k3.1-pro](https://www.alibabacloud.com/help/en/model-studio/kimi-k3-1-pro) 采用阿里云百炼国际区参考价。缓存写入按普通输入价估算。未配置单价时只显示用量。普通请求和摘要请求都会追加到 `.usage/today.jsonl`，只记录用量和费用等统计信息。该文件跨启动追加，不按日期自动清空，面板只统计本次运行。

运行 `pnpm test` 可离线验证，不需要模型密钥。

## 生成并预览页面

仓库提供了 [app/index.html](app/index.html) 作为浏览器入口。第一次使用时，可以把下面的要求发给助手。

> 请保留 app/index.html，创建 app/App.tsx 和 app/styles.css，实现一个带加减按钮的 React 计数器。在 App.tsx 中用 createRoot 挂载到 #root，完成后调用 start_preview。

打开终端返回的地址，默认是 [http://localhost:8080](http://localhost:8080)。浏览器需要联网加载 React 和 Babel。正常退出对话时，程序会关闭自己启动的预览服务。

默认情况下，Git 只跟踪 `app/` 下的 `index.html`。生成的页面源码需要另行保存或调整忽略规则后再提交。

## 从源码看一次对话

以“读取 package.json”为例，可以按下面的顺序跟读代码。

1. [命令行入口](src/index.ts) 选择[交互界面](src/ui/tui.ts)或[文本界面](src/ui/plain.ts)。两种界面都把输入交给[应用层](src/application.ts)的 `submit`。它先分发命令，普通问题进入队列，轮到执行时保存用户输入、[组装系统提示词](src/context/prompt-builder.ts)。
2. [Agent 循环](src/agent/loop.ts) 把问题和可用工具发给模型，把回复片段和工具进度转换成[事件](src/agent/events.ts)。[对话区](src/ui/transcript.ts)把文字追加到当前回答，按调用 ID 更新对应的工具行。如果模型请求读取文件，[工具注册表](src/tools/registry.ts) 会调用 [read_file](src/tools/file-tools.ts)。
3. 工具结果加入对话，模型在下一步根据文件内容作答。如果模型没有继续调用工具，本轮就结束。[会话存储](src/session/store.ts) 将新增的回复和工具结果按顺序写入文件。

每轮最多执行 15 步。遇到[可重试的错误](src/agent/retry.ts)时，每步最多重试 3 次。收到工具调用后不再自动重试这一步，以免重复写入。[循环检测](src/agent/loop-detection.ts) 会提醒模型调整重复操作，严重时停止本轮。进程内累计的输入和输出超过 500,000 tokens 时，程序会在当前步骤结束后停止本轮。这个计数会随进程重启而重置，不能用作账单上限。

### 工具速查

| 用途 | 工具 |
| --- | --- |
| [文件读写](src/tools/file-tools.ts) | `list_directory`、`read_file`、`write_file`（覆盖写入）、`edit_file` |
| [本地检索](src/tools/search-tools.ts) | `glob` 按路径匹配文件，`grep` 搜索文件内容 |
| [网页检索](src/tools/search-tools.ts) | `web_search`、`fetch_url` |
| [执行命令](src/tools/shell-tools.ts) | `bash`，单次超时 10 秒 |
| [项目知识库](src/tools/rag-tools.ts) | `rag_ingest` 导入文档，`rag_search` 检索相关片段 |
| [跨会话记忆](src/tools/memory-tools.ts) | `memory`，保存、列出、搜索、读取、删除或检查记忆 |
| [Supabase 示例插件](src/plugins/supabase-plugin.ts) | `supabase__list_tables` 列出表名、`supabase__query` 查询、`supabase__insert` 模拟插入 |
| [辅助工具](src/tools/utility-tools.ts) | `start_preview`、`calculator`、`get_weather`（固定示例数据） |
| [GitHub MCP](src/tools/index.ts) | 模型先用 `tool_search` 获取指定工具的参数定义，下一步即可调用对应的 `mcp__github__*` 工具 |

修改源码后，可运行 `pnpm exec tsc --noEmit` 检查 TypeScript 类型，无需连接模型服务。
