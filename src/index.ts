import 'dotenv/config';
import type { ModelMessage } from 'ai'
import { createOpenAI } from '@ai-sdk/openai';
import { createInterface } from 'node:readline'
import { initToolRegistry } from './tools'
import { agentLoop, type BudgetState } from './agent/loop'
import { SessionStore } from './session/store'
import {
  PromptBuilder, coreRules, toolGuide, deferredTools, sessionContext,
} from './context/prompt-builder';
import type { PromptContext } from './context/prompt-builder';
import { Conversation } from './context/conversation';
import { UsageTracker } from './usage/tracker';
import { buildContextSnapshot, renderContextView, renderUsageView } from './context/view';
import { TokenTracker } from './context/defense';

// 通过环境变量指定的 OpenAI 兼容接口连接模型服务。
const oai = createOpenAI({
  baseURL: process.env.OPEN_AI_BASE_URL,
  apiKey: process.env.OPEN_AI_API_KEY,
});

const model = oai.chat(process.env.OPEN_AI_MODEL?.trim() || 'deepseek-v4.1-flash-1017')

// 注册模型可调用的工具，键名就是工具名称。
const registry = await initToolRegistry()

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
  .pipe('sessionContext', sessionContext());

// 系统提示词只在启动时生成一次，历史消息数只统计这次恢复的消息。
const promptCtx: PromptContext = {
  toolCount: registry.getActiveTools().length,
  deferredToolSummary: registry.getDeferredToolSummary(),
  sessionMessageCount: entries.length,
  sessionId,
};
const SYSTEM = builder.build(promptCtx);
builder.debug(promptCtx);  // 显示各模块状态

function showContext() {
  const snapshot = buildContextSnapshot({
    model: model.modelId,
    windowTokens: tokenTracker.windowSize,
    system: SYSTEM,
    tools: registry.describeActiveTools(),
    messages: conversation.history,
  });
  console.log(renderContextView(snapshot));
}

// 本地命令不写进对话历史，也不会触发模型请求。
function handleCommand(input: string) {
  const cmd = input.replace(/^\//, '').toLowerCase();
  if (cmd === 'context') showContext();
  else if (cmd === 'usage') console.log(renderUsageView(tracker));
  else if (cmd === 'cache off' || cmd === 'cache on') {
    tracker.cacheEnabled = cmd === 'cache on';
    console.log(tracker.cacheEnabled ? '后续按接口报告的缓存用量估算费用' : '后续按未命中全价模拟，不改变服务端缓存');
  } else return false;
  return true;
}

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

    if (handleCommand(trimmed)) {
      ask();
      return;
    }

    // 先保存用户输入，即使模型调用中断，也能从文件中恢复这条消息。
    const userMsg: ModelMessage = { role: 'user', content: trimmed };
    conversation.append([userMsg]);
    await agentLoop(model, registry, conversation, SYSTEM, budget, tracker);

    // 本轮回复结束后，再等待下一次输入。
    ask()
  })
}

console.log('Mini Agent v0.1 (type "exit" to quit)\n');
console.log('/context 上下文占用  /usage 用量与费用  /cache off|on 模拟关闭或开启缓存优惠');
showContext();
ask();
