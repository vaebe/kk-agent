import { setTimeout as sleep } from 'node:timers/promises';
import { streamText, type ModelMessage, type LanguageModel } from 'ai';
import { normalizeUsage, readCacheHit, type UsageTracker } from '../usage/tracker';
import type { Conversation } from '../context/conversation';
import { isFailure, textToolResultOutput } from '../context/tool-result-output';
import type { ToolRegistry } from '../tools/registry';
import { errorText } from '../log';
import type { TurnOptions } from './events';
import { detect, recordCall, recordResult, resetHistory } from './loop-detection';
import { isRetryable, calculateDelay } from './retry';

const MAX_STEPS = 15;
const MAX_RETRIES = 3;

export interface BudgetState {
  used: number;
  limit: number;
}

// 每次重试都重新创建本次请求的临时状态。只有成功的步骤才会写入会话。
async function requestStep(
  model: LanguageModel,
  registry: ToolRegistry,
  system: string,
  messages: ModelMessage[],
  { emit = () => {}, signal }: TurnOptions,
) {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    let hasToolCall = false;
    let shouldBreak = false;
    const reminders: ModelMessage[] = [];
    let rawHit: number | undefined;
    try {
      const result = streamText({
        model,
        system,
        messages,
        tools: registry.toAISDKFormat(signal),
        abortSignal: signal,
        providerOptions: { openai: { reasoningEffort: 'low' } },
        include: { rawChunks: true },
        maxRetries: 0,
        onError: () => {}, // 从下面的流统一处理错误，避免 SDK 直接打印。
      });

      for await (const part of result.stream) {
        signal?.throwIfAborted();
        switch (part.type) {
          case 'error':
            throw part.error;
          case 'raw':
            rawHit = readCacheHit(part.rawValue) ?? rawHit;
            break;
          case 'text-delta':
            emit({ type: 'text', text: part.text });
            break;
          case 'tool-call': {
            hasToolCall = true;
            emit({
              type: 'tool-start',
              id: part.toolCallId,
              name: part.toolName,
              input: part.input,
            });
            const detection = detect(part.toolName, part.input);
            if (detection.stuck) {
              emit({ type: 'notice', text: detection.message });
              if (detection.level === 'critical') shouldBreak = true;
              else
                reminders.push({
                  role: 'user',
                  content: `[系统提醒] ${detection.message}。请换一个思路解决问题，不要重复同样的操作。`,
                });
            }
            recordCall(part.toolName, part.input);
            break;
          }
          case 'tool-error':
          case 'tool-result': {
            if (part.type === 'tool-result' && part.preliminary) break;
            const output = part.type === 'tool-error' ? errorText(part.error) : part.output;
            const failed =
              part.type === 'tool-error' ||
              (typeof output === 'string' && isFailure(textToolResultOutput(output)));
            // 并发工具可能倒序返回，每条结果自己携带调用 ID 和原始参数。
            emit({ type: 'tool-end', id: part.toolCallId, output, failed });
            recordResult(part.toolName, part.input, output);
            break;
          }
        }
      }
      signal?.throwIfAborted();
      const replies = (await result.finalStep).response.messages;
      const usage = await result.usage;
      return { messages: [...replies, ...reminders], usage, rawHit, hasToolCall, shouldBreak };
    } catch (error) {
      signal?.throwIfAborted();
      // 工具可能已经写过文件，不能为了重新显示半截回答而重复执行。
      if (hasToolCall || attempt > MAX_RETRIES || !isRetryable(error)) throw error;
      const delay = calculateDelay(attempt);
      emit({ type: 'retry', attempt, delay });
      await sleep(delay, undefined, { signal });
    }
  }
}

export async function agentLoop(
  model: LanguageModel,
  registry: ToolRegistry,
  conversation: Conversation,
  system: string,
  budget: BudgetState,
  tracker?: UsageTracker,
  options: TurnOptions = {},
) {
  const { emit, signal } = options;
  const notice = (text: string) => emit?.({ type: 'notice', text });
  resetHistory();

  for (let step = 1; step <= MAX_STEPS; step++) {
    signal?.throwIfAborted();
    if (budget.used >= budget.limit) return notice('[Token 预算耗尽]');
    emit?.({ type: 'step', step });
    const prepared = await conversation.prepare(
      model,
      system,
      registry.describeActiveTools(),
      tracker,
      notice,
      signal,
    );
    budget.used += prepared.usedTokens;
    if (prepared.full) return notice('[上下文已满，本步未发送，请缩短输入或开启新会话]');
    if (budget.used >= budget.limit) return notice('[Token 预算耗尽]');

    const result = await requestStep(model, registry, system, prepared.messages, options);
    const usage = normalizeUsage(result.usage, result.rawHit);
    const record = tracker?.record(typeof model === 'string' ? model : model.modelId, usage);
    conversation.append(result.messages, result.usage.inputTokens);
    budget.used += (result.usage.inputTokens ?? 0) + (result.usage.outputTokens ?? 0);
    emit?.({ type: 'usage', ...budget, cached: usage.cacheReadTokens, cost: record?.cost });

    if (result.shouldBreak) return notice('[循环检测触发，Agent 已停止]');
    if (budget.used >= budget.limit) return notice('[Token 预算耗尽，强制停止]');
    if (!result.hasToolCall) return;
  }
  notice('[达到最大步数限制，强制停止]');
}
