import { streamText, type ModelMessage, type LanguageModel } from 'ai';
import { normalizeUsage, readCacheHit, type UsageTracker } from '../usage/tracker';
import type { Conversation } from '../context/conversation';
import type { ToolRegistry } from '../tools/registry'
import { detect, recordCall, recordResult, resetHistory } from './loop-detection';
import { isRetryable, calculateDelay, sleep } from './retry';

// 最多执行多少步
const MAX_STEPS = 15;
// 最多重试几次
const MAX_RETRIES = 3;

// 预算状态
export interface BudgetState {
  used: number;
  limit: number;
}

export async function agentLoop(
  model: LanguageModel,
  registry: ToolRegistry,
  conversation: Conversation,
  system: string,
  budget: BudgetState,
  tracker?: UsageTracker,
) {
  let step = 0;
  resetHistory();

  while (step < MAX_STEPS) {
    if (budget.used >= budget.limit) {
      console.log('[Token 预算耗尽]');
      break;
    }
    step++;
    console.log(`\n--- Step ${step} ---`);

    const prepared = await conversation.prepare(model, system, registry.describeActiveTools(), tracker);
    budget.used += prepared.usedTokens;
    if (prepared.full || budget.used >= budget.limit) {
      console.log(prepared.full ? '[上下文已满，本步未发送，请缩短输入或开启新会话]' : '[Token 预算耗尽]');
      break;
    }

    // 记录本步是否调用工具，用于决定是否继续请求模型。
    let hasToolCall = false;
    let fullText = '';
    let shouldBreak = false;
    let lastToolCall: { name: string; input: unknown } | null = null;
    const reminders: ModelMessage[] = [];
    let replies: ModelMessage[];
    let rawHit: number | undefined;
    let stepUsage: Awaited<ReturnType<typeof streamText>['usage']>;

    // 步骤级重试：包裹整个 stream 消费过程
    for (let attempt = 1; ; attempt++) {
      try {
        const result = streamText({
          model,
          system,
          tools: registry.toAISDKFormat(),
          messages: prepared.messages,
          providerOptions: {
            openai: {
              reasoningEffort: 'low',
            },
          },
          include: { rawChunks: true },
          maxRetries: 0,
          onError: () => { }
        });

        // 按事件类型展示回复文本、工具参数和执行结果。
        for await (const part of result.stream) {
          switch (part.type) {
            case 'raw':
              rawHit = readCacheHit(part.rawValue) ?? rawHit;
              break;

            case 'text-delta':
              // 控制台输出
              process.stdout.write(part.text);
              fullText += part.text;
              break;

            case 'tool-call': {
              hasToolCall = true;
              lastToolCall = { name: part.toolName, input: part.input };
              console.log(`  [调用: ${part.toolName}(${JSON.stringify(part.input)})]`);

              const detection = detect(part.toolName, part.input);
              if (detection.stuck) {
                console.log(`  ${detection.message}`);
                if (detection.level === 'critical') {
                  shouldBreak = true;
                } else {
                  reminders.push({
                    role: 'user' as const,
                    content: `[系统提醒] ${detection.message}。请换一个思路解决问题，不要重复同样的操作。`,
                  });
                }
              }
              recordCall(part.toolName, part.input);
              break;
            }

            case 'tool-result':
              console.log(`  [结果: ${JSON.stringify(part.output)}]`);
              if (lastToolCall) {
                recordResult(lastToolCall.name, lastToolCall.input, part.output);
              }
              break;
          }
        }

        replies = (await result.finalStep).response.messages;
        // 本次对话的消耗 token 信息
        stepUsage = await result.usage;

        break;
      } catch (error) {
        // 超过重试次数--直接抛错
        if (attempt > MAX_RETRIES || !isRetryable(error as Error)) throw error;
        const delay = calculateDelay(attempt);
        console.log(`  [重试] 第 ${attempt}/${MAX_RETRIES} 次失败，${delay}ms 后重试...`);
        await sleep(delay);
        rawHit = undefined;
        reminders.length = 0;
        hasToolCall = false;
        fullText = '';
        shouldBreak = false;
        lastToolCall = null;
      }
    }

    // 只在本步成功后记一次账。缓存折扣影响费用，不改变上下文大小或 Token 预算。
    const modelId = typeof model === 'string' ? model : model.modelId;
    const usage = normalizeUsage(stepUsage, rawHit);
    const record = tracker?.record(modelId, usage);
    if (record && usage.cacheReadTokens > 0) {
      const cost = record.cost === null ? '未配置单价' : '$' + record.cost.toFixed(8);
      console.log(`  [cache hit] 命中 ${usage.cacheReadTokens} tokens，本步估算 ${cost}`);
    }

    // inputTokens 只覆盖刚发送的输入，本步新增的消息需要另计。
    conversation.append([...replies, ...reminders], stepUsage.inputTokens);
    budget.used += (stepUsage.inputTokens ?? 0) + (stepUsage.outputTokens ?? 0);

    if (shouldBreak) {
      console.log('\n[循环检测触发，Agent 已停止]');
      break;
    }

    const pct = Math.round(budget.used / budget.limit * 100);
    console.log(`  [Token] ${budget.used}/${budget.limit} (${pct}%)`);
    if (budget.used >= budget.limit) {
      console.log('\n[Token 预算耗尽，强制停止]');
      break;
    }

    // 本步没有工具调用时，结束本轮循环。
    if (!hasToolCall) {
      if (fullText) console.log();
      break;
    }

    console.log('  → 继续下一步...');
  }

  if (step >= MAX_STEPS) {
    console.log('\n[达到最大步数限制，强制停止]');
  }
}
