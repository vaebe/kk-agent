import 'dotenv/config';
import type { ModelMessage } from 'ai'
import { createOpenAI } from '@ai-sdk/openai';
import { createInterface } from 'node:readline'
import { embeddingConfig } from './rag/embedder';
import { createKnowledgeBase } from './rag/knowledge-base';
import { ragContext } from './context/prompt-pipes';
import { MemoryStore } from './memory/store';
import { createDispatcher } from './commands';
import { initToolRegistry } from './tools'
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

// 通过环境变量指定的 OpenAI 兼容接口连接模型服务。
const oai = createOpenAI({
  baseURL: process.env.OPEN_AI_BASE_URL,
  apiKey: process.env.OPEN_AI_API_KEY,
});

const model = oai.chat(process.env.OPEN_AI_MODEL?.trim() || 'deepseek-v4.1-flash-1017')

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

// 预算由调用方持有，跨轮持续累计——agentLoop 只负责消费它
const budget: BudgetState = { used: 0, limit: 500000 };

// 从终端读取用户输入，并在终端显示提示。
const rl = createInterface({ input: process.stdin, output: process.stdout })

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

// 本地命令不写进对话历史。导入使用百炼时会请求向量接口。
const handleCommand = createDispatcher({ kb, tracker, memoryStore, showContext });

async function ask() {
  rl.question('\n你：', async (input) => {
    // 去除输入首尾的空白。
    const trimmed = input.trim()
    // 输入为空或输入 exit 时退出。
    if (!trimmed || trimmed === 'exit') {
      console.log('Bye!');
      rl.close();
      return;
    }

    // 输入 /memory 会在本地打印列表并返回 true，随后重新等待输入。
    // 输入“请记住我喜欢 TS 示例”会返回 false，继续往下交给模型判断是否调用 memory 工具。
    if (await handleCommand(trimmed)) {
      ask();
      return;
    }

    // 先保存用户输入，即使模型调用中断，也能从文件中恢复这条消息。
    const userMsg: ModelMessage = { role: 'user', content: trimmed };
    conversation.append([userMsg]);
    // 例如上一轮保存了“讲解偏好”，这里重新组装提示词，模型就能看到这条记忆的文件名和摘要。
    // 本轮若又保存了记忆，模型先从工具返回值知道保存结果，下一轮才会看到更新后的索引。
    const system = builder.build(makePromptCtx());
    await agentLoop(model, registry, conversation, system, budget, tracker);

    // 本轮回复结束后，再等待下一次输入。
    ask()
  })
}

console.log('Mini Agent v0.1 (type "exit" to quit)\n');
builder.debug(makePromptCtx());
console.log('/rag 查看知识库  /ingest 文件路径 导入文档');
console.log('/memory 查看记忆  /memory search 关键词 搜索记忆');
console.log('/context 上下文占用  /usage 用量与费用  /cache off|on 模拟关闭或开启缓存优惠');
showContext();
ask();
