import type { ModelMessage, ToolResultPart } from 'ai';
import {
  isFailure,
  textToolResultOutput,
  toolResultOutputToText,
  truncateText,
} from './tool-result-output';

// ── Layer 1: Token Estimation ────────────────────────

const CONTEXT_WINDOW = 200_000;
export const ACTION_RATIO = 0.75;
const TOKENS_PER_CHAR = 1.2 / 4;

export class TokenTracker {
  constructor(readonly windowSize = CONTEXT_WINDOW) {
    if (!Number.isSafeInteger(windowSize) || windowSize <= 0)
      throw new Error('CONTEXT_WINDOW 必须为正整数');
  }

  private lastPreciseCount = 0;
  private pendingChars = 0;

  updateFromAPI(promptTokens: number): void {
    this.lastPreciseCount = promptTokens;
    this.pendingChars = 0;
  }

  addMessage(message: ModelMessage): void {
    this.pendingChars += countMessageChars(message);
  }

  addMessages(messages: ModelMessage[]): void {
    for (const message of messages) {
      this.addMessage(message);
    }
  }

  replaceMessages(before: ModelMessage[], after: ModelMessage[]): void {
    this.pendingChars += countMessagesChars(after) - countMessagesChars(before);
  }

  get estimatedTokens(): number {
    return Math.max(0, this.lastPreciseCount + Math.ceil(this.pendingChars * TOKENS_PER_CHAR));
  }

  get status(): { tokens: number; percent: number; needsAction: boolean } {
    const tokens = this.estimatedTokens;
    const percent = Math.round((tokens / this.windowSize) * 100);
    return {
      tokens,
      percent,
      needsAction: tokens >= this.windowSize * ACTION_RATIO,
    };
  }

  truncationConfig(messages: ModelMessage[]): TruncationConfig {
    // 只把剩余空间折算成字符，保留 API 校准过的系统提示和工具定义开销。
    const remainingTokens = this.windowSize * ACTION_RATIO - this.estimatedTokens;
    return {
      maxSingleResult: Math.floor(this.windowSize * 0.5 * 2),
      contextBudgetChars:
        countMessagesChars(messages) + Math.floor(remainingTokens / TOKENS_PER_CHAR),
    };
  }
}

function countMessageChars(message: ModelMessage): number {
  let chars = 0;
  if (typeof message.content === 'string') {
    return message.content.length;
  }
  if (!Array.isArray(message.content)) return chars;

  for (const part of message.content) {
    if ('text' in part && typeof part.text === 'string') {
      chars += part.text.length;
    } else if ('output' in part) {
      chars += toolResultOutputToText(part.output).length;
    } else if ('input' in part) {
      chars += JSON.stringify(part.input)?.length ?? 0;
    }
  }
  return chars;
}

function countMessagesChars(messages: readonly ModelMessage[]): number {
  let chars = 0;
  for (const message of messages) {
    chars += countMessageChars(message);
  }
  return chars;
}

export function estimateMessageTokens(messages: readonly ModelMessage[]): number {
  const chars = countMessagesChars(messages);
  // 4 chars per token, with 1.2x safety factor for Chinese
  return Math.ceil(chars * TOKENS_PER_CHAR);
}

// ── Layer 2: Dynamic Tool Result Truncation ──────────

interface TruncationConfig {
  maxSingleResult: number;
  contextBudgetChars: number;
}

const DEFAULT_TRUNCATION = new TokenTracker().truncationConfig([]);

export function truncateToolResults(
  messages: ModelMessage[],
  config: TruncationConfig = DEFAULT_TRUNCATION,
): { messages: ModelMessage[]; truncated: number; compacted: number } {
  let truncated = 0;
  let compacted = 0;

  // 一条消息可能同时包含多个结果和审批，只替换命中的结果。
  const limited = mapResults(messages, (part) => {
    const text = toolResultOutputToText(part.output);
    if (text.length <= config.maxSingleResult || isFailure(part.output)) return part;
    truncated++;
    return { ...part, output: textToolResultOutput(truncateText(text, config.maxSingleResult)) };
  });

  let excess = countMessagesChars(limited) - config.contextBudgetChars;
  if (excess <= 0) return { messages: limited, truncated, compacted };

  const result = mapResults(limited, (part) => {
    if (excess <= 0 || isFailure(part.output)) return part;
    const marker = `[compacted: ${part.toolName}]`;
    const saved = toolResultOutputToText(part.output).length - marker.length;
    if (saved <= 0) return part;
    excess -= saved;
    compacted++;
    return { ...part, output: textToolResultOutput(marker) };
  });
  return { messages: result, truncated, compacted };
}

function mapResults(
  messages: ModelMessage[],
  transform: (part: ToolResultPart, index: number) => ToolResultPart,
): ModelMessage[] {
  return messages.map((message, index) => {
    if (message.role !== 'tool') return message;
    const copy = { ...message };
    for (let i = 0; i < copy.content.length; i++) {
      const part = copy.content[i];
      if (part.type !== 'tool-result') continue;
      const next = transform(part, index);
      if (part === next) continue;
      if (copy.content === message.content) copy.content = copy.content.slice();
      copy.content[i] = next;
    }
    return copy.content === message.content ? message : copy;
  });
}

// ── Layer 3: TTL Pruning ─────────────────────────────

interface TTLConfig {
  softTTLMs: number;
  hardTTLMs: number;
  keepHeadTail: number;
}

const DEFAULT_TTL: TTLConfig = {
  softTTLMs: 5 * 60 * 1000, // 5 minutes
  hardTTLMs: 10 * 60 * 1000, // 10 minutes
  keepHeadTail: 500, // chars to keep in soft prune
};

export interface PruneResult {
  messages: ModelMessage[];
  softPruned: number;
  hardPruned: number;
}

export function ttlPrune(
  messages: ModelMessage[],
  timestamps: Map<number, number>,
  config: TTLConfig = DEFAULT_TTL,
): PruneResult {
  const now = Date.now();
  let softPruned = 0;
  let hardPruned = 0;

  const result = mapResults(messages, (part, index) => {
    // index 是整条工具消息的下标。同一条消息里的多个工具结果共用这个时间。
    const timestamp = timestamps.get(index);
    // 缺少时间或时间无效时，无法判断是否过期，保留原结果。
    if (timestamp === undefined || !Number.isFinite(timestamp)) return part;
    // 两个时间戳相减，得到已经过去的毫秒数。例如 5 分钟就是 5 × 60 × 1000 毫秒。
    const age = now - timestamp;
    if (age < config.softTTLMs || isFailure(part.output)) return part;

    const text = toolResultOutputToText(part.output);
    if (
      text.startsWith('[tool result expired:') ||
      text.startsWith('[compacted:') ||
      text === '[tool result cleared]'
    )
      return part;
    if (age >= config.hardTTLMs) {
      hardPruned++;
      return { ...part, output: textToolResultOutput(`[tool result expired: ${part.toolName}]`) };
    }

    const keep = config.keepHeadTail;
    const marker = '\n[soft pruned]\n';
    if (text.length <= keep * 2 + marker.length) return part;
    softPruned++;
    return {
      ...part,
      output: textToolResultOutput(text.slice(0, keep) + marker + text.slice(text.length - keep)),
    };
  });

  return { messages: result, softPruned, hardPruned };
}

// ── Combined Defense ─────────────────────────────────

export interface DefenseResult {
  messages: ModelMessage[];
  truncated: number;
  compacted: number;
  softPruned: number;
  hardPruned: number;
}

export function applyDefense(
  messages: ModelMessage[],
  timestamps: Map<number, number>,
  config: TruncationConfig = DEFAULT_TRUNCATION,
): DefenseResult {
  // Layer 2: truncate oversized tool results
  const trunc = truncateToolResults(messages, config);

  // Layer 3: TTL prune old tool results
  const prune = ttlPrune(trunc.messages, timestamps);

  return {
    messages: prune.messages,
    truncated: trunc.truncated,
    compacted: trunc.compacted,
    softPruned: prune.softPruned,
    hardPruned: prune.hardPruned,
  };
}
