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
import { TokenTracker } from './context/defense';

// 通过环境变量指定的 OpenAI 兼容接口连接模型服务。
const oai = createOpenAI({
  baseURL: process.env.OPEN_AI_BASE_URL,
  apiKey: process.env.OPEN_AI_API_KEY,
});

const model = oai.chat('deepseek-v4.1-flash-1017')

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
const tracker = new TokenTracker(process.env.CONTEXT_WINDOW === undefined ? undefined : Number(process.env.CONTEXT_WINDOW));
const entries = isContinue ? store.loadEntries() : [];
const conversation = new Conversation(store, tracker, entries);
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

    // 先保存用户输入，即使模型调用中断，也能从文件中恢复这条消息。
    const userMsg: ModelMessage = { role: 'user', content: trimmed };
    conversation.append([userMsg]);
    await agentLoop(model, registry, conversation, SYSTEM, budget);

    // 本轮回复结束后，再等待下一次输入。
    ask()
  })
}

console.log('Mini Agent v0.1 (type "exit" to quit)\n');
ask();
