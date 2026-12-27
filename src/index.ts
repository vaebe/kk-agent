import 'dotenv/config';
import { createOpenAI } from '@ai-sdk/openai';
import { createInterface } from 'node:readline'
import { embeddingConfig } from './rag/embedder';
import { createKnowledgeBase } from './rag/knowledge-base';
import { ragContext } from './context/prompt-pipes';
import { MemoryStore } from './memory/store';
import { SkillLoader } from './skills/loader';
import { createDispatcher } from './commands';
import { createSkillCommands } from './commands/skill';
import { createPluginCommands } from './commands/plugin';
import { createChannelCommands } from './commands/channel';
import { ChannelGateway } from './channels/gateway';
import { FeishuChannel } from './channels/feishu';
import { PluginManager } from './plugins/manager';
import { supabasePlugin } from './plugins/supabase-plugin';
import type { PluginDefinition } from './plugins/types';
import { initToolRegistry, printToolStats } from './tools';
import { agentLoop, type BudgetState } from './agent/loop'
import { SessionStore } from './session/store'
import {
  PromptBuilder, coreRules, toolGuide, deferredTools, sessionContext,
} from './context/prompt-builder';
import type { PromptContext } from './context/prompt-builder';
import { Conversation } from './context/conversation';
import { UsageTracker } from './usage/tracker';
import { buildContextSnapshot, renderContextView } from './context/view';
import { TokenTracker } from './context/defense';
import { error } from 'node:console';

// 通过环境变量指定的 OpenAI 兼容接口连接模型服务。
const oai = createOpenAI({
  baseURL: process.env.OPEN_AI_BASE_URL,
  apiKey: process.env.OPEN_AI_API_KEY,
});

const { OPEN_AI_MODEL } = process.env
if (!OPEN_AI_MODEL) {
  throw error('OPEN_AI_MODEL 未配置！')
}

const model = oai.chat(OPEN_AI_MODEL)

// 注册模型可调用的工具，键名就是工具名称。
// 终端命令和模型工具共用同一个 MemoryStore。
// 即使没有传 --continue，也会加载当前项目的记忆。--continue 只决定是否恢复聊天记录。
const memoryStore = new MemoryStore();
memoryStore.init();
// 每种向量模型使用独立的数据库。聊天模型继续使用上面的 OpenAI 兼容接口。
const kb = createKnowledgeBase('.', embeddingConfig(process.env));
const registry = await initToolRegistry(memoryStore, kb);
await kb.syncDocs();
process.once('exit', () => kb.close());

// load 找出项目里有哪些技能。activeSkills 只记录本次运行中用户激活了哪些。
const skillLoader = new SkillLoader();
const loadedSkills = skillLoader.load();
const activeSkills = new Set<string>();

// availablePlugins 保存可选的插件定义。pluginManager 只记录当前加载成功的插件。
const availablePlugins = new Map<string, PluginDefinition>([
  [supabasePlugin.name, supabasePlugin],
]);
const pluginManager = new PluginManager(registry);
for (const plugin of availablePlugins.values()) {
  try {
    const tools = await pluginManager.load(plugin);
    console.log(`[plugins] 已加载 ${plugin.name}，注册了 ${tools.length} 个工具`);
  } catch (error) {
    // 单个插件启动失败，其他插件和内置工具仍然可以用。
    console.error(`[plugins] 加载 ${plugin.name} 失败`, error instanceof Error ? error.message : error);
  }
}
printToolStats();

// 预算由调用方持有，跨轮持续累计——agentLoop 只负责消费它
const budget: BudgetState = { used: 0, limit: 500000 };

// 从终端读取用户输入，并在终端显示提示。
const rl = createInterface({ input: process.stdin, output: process.stdout })
const inputPrompt = '\n你：';

// 飞书可能在用户打字时才连上。先让出输入区，打印状态后再恢复原来的文字和光标。
function printChannelStatus(message: string) {
  if (rl.getPrompt() !== inputPrompt) {
    console.log(message);
    return;
  }

  const { rows } = rl.getCursorPos();
  if (rl.terminal) {
    process.stdout.moveCursor(0, -rows);
    process.stdout.cursorTo(0);
    process.stdout.clearScreenDown();
  }
  console.log('\n' + message);
  // prompt(true) 会从当前光标向上重绘输入区，先给换行和长输入留出位置。
  if (rl.terminal) process.stdout.write('\n'.repeat(rows));
  rl.prompt(true);
}

// --continue 会读取默认会话。普通启动从空历史开始，后续消息仍追加到同一个文件。
const isContinue = process.argv.includes('--continue');
const sessionId = 'default';
const store = new SessionStore(sessionId);
const tokenTracker = new TokenTracker(process.env.CONTEXT_WINDOW === undefined ? undefined : Number(process.env.CONTEXT_WINDOW));
const entries = isContinue ? store.loadEntries() : [];
const conversation = new Conversation(store, tokenTracker, entries);
// TokenTracker 管本次请求能装多少，UsageTracker 管历次调用一共花多少。
const tracker = new UsageTracker('.usage/today.jsonl');
console.log(entries.length ? `[Session] 恢复 ${entries.length} 条历史消息` : '[Session] 新会话');

const builder = new PromptBuilder()
  .pipe('coreRules', coreRules())
  .pipe('toolGuide', toolGuide())
  .pipe('deferredTools', deferredTools())
  // 把记忆索引放在固定规则和工具说明之后。记忆变化时，前面的提示词仍能保持一致。
  .pipe('memoryContext', ctx => ctx.memorySection ?? null)
  .pipe('ragContext', ragContext(kb))
  .pipe('skillContext', () => skillLoader.buildPromptSection(activeSkills))
  .pipe('sessionContext', sessionContext());

// 每次用户提问前重新读取索引。同一轮的多个工具步骤共用这份提示词。
function makePromptCtx(): PromptContext {
  return {
    toolCount: registry.getActiveTools().length,
    deferredToolSummary: registry.getDeferredToolSummary(),
    memorySection: memoryStore.buildPromptSection(),
    sessionMessageCount: entries.length,
    sessionId,
  };
}

function showContext() {
  const ctx = makePromptCtx();
  const snapshot = buildContextSnapshot({
    model: model.modelId,
    windowTokens: tokenTracker.windowSize,
    system: builder.build(ctx),
    memory: ctx.memorySection,
    tools: registry.describeActiveTools(),
    messages: conversation.history,
  });
  console.log(renderContextView(snapshot));
}

// 通道和终端使用同一套工具和提示词。会话编号、消息条数来自当前发消息的人。
const gateway = new ChannelGateway({
  model, registry, budget, tracker,
  windowSize: tokenTracker.windowSize,
  buildSystem: (sessionId, sessionMessageCount) => builder.build({
    ...makePromptCtx(), sessionId, sessionMessageCount,
  }),
});
gateway.register(new FeishuChannel({
  appId: process.env.FEISHU_APP_ID || '',
  appSecret: process.env.FEISHU_APP_SECRET || '',
  onReady: () => printChannelStatus('[feishu] 长连接已建立'),
}));
await gateway.startAll();

// 普通提问、/dream 和技能快捷命令共用会话存档、上下文保护、预算和费用统计。
async function runTurn(prompt: string) {
  // 先保存输入，即使模型调用中断，也能从文件中恢复这条消息。
  conversation.append([{ role: 'user', content: prompt }]);
  // 本轮工具写入的记忆会在下一轮重新组装提示词时出现在索引里。
  const system = builder.build(makePromptCtx());
  await gateway.runInOrder(() => agentLoop(model, registry, conversation, system, budget, tracker));
}

const handleCommand = createDispatcher(
  { kb, tracker, memoryStore, showContext, runTurn },
  [
    ...createChannelCommands(gateway),
    ...createPluginCommands(pluginManager, availablePlugins),
    ...createSkillCommands(skillLoader, activeSkills),
  ],
);

async function ask() {
  rl.question(inputPrompt, async (input) => {
    // 去除输入首尾的空白。
    const trimmed = input.trim()
    // 输入为空或输入 exit 时退出。
    if (!trimmed || trimmed === 'exit') {
      console.log('Bye!');
      await gateway.stopAll();
      await pluginManager.unloadAll();
      rl.close();
      return;
    }

    // 命令已经处理过的输入不再发送。例如 /code-review 已经调用过一次 runTurn。
    const handled = await handleCommand(trimmed);
    if (!handled) await runTurn(trimmed);

    // 本轮回复结束后，再等待下一次输入。
    ask()
  })
}

console.log('Mini Agent v0.1 (type "exit" to quit)\n');
builder.debug(makePromptCtx());
console.log('/rag 查看知识库  /ingest 文件路径 导入文档');
console.log('/memory 查看记忆  /memory search 关键词 搜索记忆');
console.log('/lint 本地检查记忆  /dream 让模型整理记忆（可能更新或删除）');
console.log('/plugin 查看插件  /plugin load <名称> 加载  /plugin unload <名称> 卸载');
console.log('/channel 查看已注册的消息通道  /channel status 查看连接状态');
console.log('/skill 查看技能  /skill load <名称> 激活  /skill unload <名称> 卸载');
for (const skill of loadedSkills) console.log(`  /${skill.name} — ${skill.description}`);
console.log('/context 上下文占用  /usage 用量与费用  /cache off|on 模拟关闭或开启缓存优惠');
showContext();
ask();
