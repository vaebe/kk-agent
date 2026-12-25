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
import { microcompact, summarize, estimateTokens } from './context/compressor';
import { textToolResultOutput } from './context/tool-result-output';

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

let messages: ModelMessage[] = [];
if (isContinue && store.exists()) {
  messages = store.load();
  console.log(`\n[Session] 恢复会话 "${sessionId}"，${messages.length} 条历史消息`);
} else {
  console.log(`\n[Session] 新会话 "${sessionId}"`);
}

let summary = '';

// ── 压缩演示 ──
const beforeTokens = estimateTokens(messages);
console.log(`\n[压缩前] ${messages.length} 条消息, ~${beforeTokens} tokens`);

// Layer 1: Microcompact
const mc = microcompact(messages);
messages = mc.messages;
const afterMCTokens = estimateTokens(messages);
console.log(`[Layer 1: Microcompact] 清理了 ${mc.cleared} 个工具结果, ~${afterMCTokens} tokens`);

// Layer 2: LLM Summarization
const compResult = await summarize(model, messages, summary);
messages = compResult.messages;
summary = compResult.summary;
const afterSumTokens = estimateTokens(messages);
if (compResult.compressedCount > 0) {
  console.log(`[Layer 2: Summarization] 压缩了 ${compResult.compressedCount} 条消息, ~${afterSumTokens} tokens`);
  console.log(`[摘要预览] ${summary.slice(0, 150)}...`);
} else {
  console.log(`[Layer 2: Summarization] 未触发（消息量不够）`);
}

console.log(`[压缩后] ${messages.length} 条消息, ~${afterSumTokens} tokens (节省 ${beforeTokens - afterSumTokens} tokens)\n`);

const builder = new PromptBuilder()
  .pipe('coreRules', coreRules())
  .pipe('toolGuide', toolGuide())
  .pipe('deferredTools', deferredTools())
  .pipe('sessionContext', sessionContext());

// 系统提示词只在启动时生成一次，历史消息数只统计这次恢复的消息。
const promptCtx: PromptContext = {
  toolCount: registry.getActiveTools().length,
  deferredToolSummary: registry.getDeferredToolSummary(),
  sessionMessageCount: messages.length,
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
    messages.push(userMsg);
    store.append(userMsg);

    // 用户输入已经写入文件，从这里开始截取本轮新增消息，避免重复保存。
    const beforeLen = messages.length;
    // 执行本轮模型与工具交互，并由循环更新对话历史。
    await agentLoop(model, registry, messages, SYSTEM, budget);

    // 按原顺序保存模型回复和工具结果，恢复时保留调用与结果的对应关系。
    const newMessages = messages.slice(beforeLen);
    store.appendAll(newMessages);
    // 本轮回复结束后，再等待下一次输入。
    ask()
  })
}

console.log('Mini Agent v0.1 (type "exit" to quit)\n');
ask();
