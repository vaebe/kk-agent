# kk-agent

kk-agent 是一个运行在终端里的 AI 编程助手。你可以用自然语言让它在项目中查找代码、解释实现、修改文件和运行测试。

它能检索项目文档，记住你的开发偏好，也能通过 GitHub MCP 查阅 Issue 和 Pull Request。会话保存在本地，退出后可以接着上次的进度继续工作。

## 快速开始

准备好 Node.js 26、pnpm 12 和一个支持流式输出与工具调用的 OpenAI 兼容模型。

```bash
git clone https://github.com/vaebe/kk-agent.git
cd kk-agent
pnpm install
cp -n .env.example .env
```

在 `.env` 中填写服务地址 `OPEN_AI_BASE_URL`、API 密钥 `OPEN_AI_API_KEY` 和模型名称 `OPEN_AI_MODEL`。

> [!WARNING]
> kk-agent 可以直接修改文件和执行命令，无需逐次确认，访问范围也不限于项目目录。建议在隔离环境中运行。

```bash
pnpm start
```

试着问它：

> 这个项目是怎么恢复上次对话的？从命令行入口开始，带我读一遍相关代码。

下次运行 `pnpm run continue` 即可恢复最近一次会话。

[了解 kk-agent 的实现原理](docs/course/README.md)
