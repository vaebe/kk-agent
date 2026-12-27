import { consoleLog, type Log } from '../log';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LanguageModelUsage } from 'ai';

export interface StepUsage {
  inputTokens: number; // 只含普通输入，下面两类缓存单独计费
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

interface ModelPricing {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

// 每百万 token 的美元参考价。DeepSeek 固定用峰时价，其他模型按阿里云百炼国际区估算。
// 缓存写入按普通输入价估算，具体报价来源见 README。
export const PRICE_TABLE: Record<string, ModelPricing> = {
  'qwen4-max': { input: 1.5, cacheWrite: 1.5, cacheRead: 0.075, output: 4.5 },
  'glm-5.4': { input: 1.4, cacheWrite: 1.4, cacheRead: 0.28, output: 4.4 },
  'kimi-k3.1-pro': { input: 2.0, cacheWrite: 2.0, cacheRead: 0.2, output: 10.0 },
  'deepseek-v4.1-flash-1214': { input: 0.3, cacheWrite: 0.3, cacheRead: 0.006, output: 1.2 },
  'deepseek-v4.1-flash-1017': { input: 0.3, cacheWrite: 0.3, cacheRead: 0.006, output: 1.2 },
};

// 部分兼容接口只在原始响应中返回 DeepSeek 的命中数，OpenAI 适配器会过滤掉这个字段。
export function readCacheHit(response: unknown): number | undefined {
  if (!response || typeof response !== 'object' || !('usage' in response)) return;
  const usage = response.usage;
  if (!usage || typeof usage !== 'object' || !('prompt_cache_hit_tokens' in usage)) return;
  const hit = usage.prompt_cache_hit_tokens;
  if (typeof hit === 'number' && Number.isSafeInteger(hit) && hit >= 0) return hit;
}

export function normalizeUsage(usage: LanguageModelUsage, rawHit?: number): StepUsage {
  // AI SDK 7 的 inputTokens 包含缓存。比如总输入 100，命中 80，普通输入只计 20。
  const details = usage.inputTokenDetails;
  const cacheReadTokens = rawHit ?? details.cacheReadTokens ?? 0;
  const cacheWriteTokens = details.cacheWriteTokens ?? 0;
  const total =
    usage.inputTokens ?? (details.noCacheTokens ?? 0) + cacheReadTokens + cacheWriteTokens;
  return {
    inputTokens: Math.max(0, total - cacheReadTokens - cacheWriteTokens),
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens: usage.outputTokens ?? 0,
  };
}

export function computeCost(model: string, usage: StepUsage): number | null {
  const price = PRICE_TABLE[model];
  if (!price) return null;
  return (
    (usage.inputTokens * price.input +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite +
      usage.outputTokens * price.output) /
    1_000_000
  );
}

interface StepRecord extends StepUsage {
  ts: number;
  model: string;
  cost: number | null;
  baselineCost: number | null;
  cacheEnabled: boolean;
}

export class UsageTracker {
  private steps: StepRecord[] = [];
  cacheEnabled = true;

  constructor(
    private logPath?: string,
    private readonly log: Log = consoleLog,
  ) {}

  record(model: string, usage: StepUsage): StepRecord {
    // 同一份输入按全价算一次，作为对照。关掉模拟时仍保留服务端实际报告的命中数。
    const baselineCost = computeCost(model, {
      inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: usage.outputTokens,
    });
    const cost = this.cacheEnabled ? computeCost(model, usage) : baselineCost;
    const step = {
      ts: Date.now(),
      model,
      ...usage,
      cost,
      baselineCost,
      cacheEnabled: this.cacheEnabled,
    };
    this.steps.push(step);

    if (this.logPath) {
      try {
        mkdirSync(dirname(this.logPath), { recursive: true });
        appendFileSync(this.logPath, JSON.stringify(step) + '\n');
      } catch (error) {
        // 日志失败不能导致模型或已完成的工具被重试。
        this.log('[usage] 用量日志写入失败', error);
      }
    }
    return step;
  }

  totals() {
    const totals: StepUsage = {
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    };
    let cost = 0;
    let baselineCost = 0;
    let priced = true;
    for (const step of this.steps) {
      totals.inputTokens += step.inputTokens;
      totals.cacheReadTokens += step.cacheReadTokens;
      totals.cacheWriteTokens += step.cacheWriteTokens;
      totals.outputTokens += step.outputTokens;
      if (step.cost === null || step.baselineCost === null) priced = false;
      else {
        cost += step.cost;
        baselineCost += step.baselineCost;
      }
    }
    const input = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens;
    return {
      ...totals,
      steps: this.steps.length,
      hitRate: input ? totals.cacheReadTokens / input : 0,
      cost: priced ? cost : null,
      baselineCost: priced ? baselineCost : null,
      savedCost: priced ? baselineCost - cost : null,
    };
  }
}
