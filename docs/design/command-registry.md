# Mini Agent 命令系统重构方案

**方案 B 已实施。** 用 TypeScript 自建轻量的 `CommandRegistry`，不增加依赖。每个命令只定义一次，执行、`/help` 和 TUI 补全共用这份定义。

## 为什么要改

以前命令分发和菜单分别维护，漏写名称的 `/skill load` 可能被当成聊天。[注册器](../../src/commands/registry.ts) 现在统一识别命令和校验参数。[应用层](../../src/application.ts) 只在分发结果为 `chat` 时自动发起对话。

## 新增命令怎么写

以 [`/usage`](../../src/commands/context.ts) 为例。将定义加入现有的命令数组即可。新分组需要在 [createCommands](../../src/commands/index.ts) 中注册。

```ts
const usage: Command = {
  name: 'usage',
  description: '本次用量和估算费用',
  ignoreCase: true,
  allowBare: true, // 沿用直接输入 usage 的写法
  execute({ tracker, log }) {
    log(renderUsageView(tracker));
  },
};
```

复杂命令按需增加 `children` 和 `argument`。例如 `/skill load code-review` 先找到 `skill`，再找到子命令 `load`，最后把 `code-review` 交给业务函数。输入 `/skill` 则执行父命令，列出技能。

## 谁负责什么

| 模块 | 职责 |
| --- | --- |
| `commands/index.ts`、`types.ts` | 声明类型，启动时注册内置命令和技能快捷命令。内置名称或别名重复时报错 |
| `commands/parser.ts` | 逐层取出命令名，保留剩余原文。按定义解析单词、整段文字或路径，检查必填项和可选值 |
| `commands/registry.ts` | 用 Map 查找命令。对外提供 `register`、`dispatch`、`list`、`complete` |
| 各业务文件、`commands/system.ts` | 保留现有业务分组。将 `/help`、`/debug`、`/exit` 归入系统命令，移除手写菜单 `menu.ts` |
| `application.ts` | 每次提交传入本轮的 `runTurn`，沿用任务队列、取消信号和事件回调。插件管理器等专用依赖在创建命令时传入 |
| `ui/completion.ts`、两个终端入口 | 将候选项交给 Pi TUI。TUI 和文本模式都根据退出结果结束输入，由应用统一清理资源 |

## 分发规则

分发结果只有三种。**handled** 表示命令已经处理，包括用法错误。**chat** 表示应用发起普通对话。**exit** 表示退出。命令执行失败时显示错误，不再尝试普通对话。

| 输入 | 预期行为 |
| --- | --- |
| `/skill load`、`/cache maybe`、`/channel stats` | 本地提示正确用法，不写会话，不调用模型 |
| `/skill load code-review` | 仅激活技能。输入 `/code-review 检查 src` 才会激活并发起一轮对话 |
| `/dream`、`dream` | 沿用记忆整理流程，只调用一次 `runTurn`，可能修改或删除记忆 |
| `/memory search Vue TS`、`搜记忆 Vue TS` | 两种写法指向同一子命令，搜索词保留内部空格 |
| `/ingest My Notes.md`、`/ingest "My Notes.md"` | 都传入 `My Notes.md`。仅路径参数去掉成对外引号，技能任务保留引号和换行 |
| `skill list`、`code-review 是什么意思` | 前者列出技能，后者照常聊天。无斜杠写法按完整命令路径逐项允许，不自动继承给子命令 |
| `exit`、`/exit` | 两种界面都由 `app.submit()` 返回 `exit`。空回车仍由界面处理，TUI 忽略，文本模式退出 |

提交未知的单段斜杠命令如 `/skil` 在本地提示。首个词内还有斜杠的路径如 `/Users/vae/project` 继续按聊天处理。因此 `/tmp` 单独开头会被当作未知命令，可写成「查看 /tmp」。

## TUI 补全

输入 `/` 显示命令，输入 `/plugin ` 显示子命令，输入 `/plugin unload ` 只显示已加载插件。技能同理。每次打开候选列表读取当前状态，不重复注册命令。技能与内置命令重名时跳过快捷入口，菜单、技能列表和提示词统一引导用户用 `/skill load <名称>` 激活。

Pi TUI 的 `getArgumentCompletions` 会替换命令名后的整段参数。补全 `/plugin unload su` 时，候选可以显示 `supabase`，插入值应为 `unload supabase`，否则会丢失子命令。`/cache` 复用校验选项，`/ingest` 提示可导入文档，普通 `@` 文件补全保持原样。

`/dream` 的定义启用了 `confirmCompletion`。输入 `/dr` 并选中该候选后，第一次 Enter 只补全，`runTurn` 调用次数为零。第二次 Enter 才执行。完整输入仍可直接执行。

## 验收

- [分发与会话测试](../../test/commands.test.ts) 使用临时工作目录和模拟模型响应，核对本地命令不写会话、普通聊天与快捷命令各执行一次。
- [技能测试](../../test/skills.test.ts)、[插件测试](../../test/plugins.test.ts) 和 [TUI 测试](../../test/tui.test.ts) 覆盖重名、动态候选、补全插入值和回车行为。
- 本地运行 `pnpm exec tsc --noEmit`、`pnpm test` 和 `git diff --check`。伪终端验证使用离线模型和模拟 MCP，未连接真实模型、GitHub 或飞书。
