import type { ModelMessage } from 'ai';
import type { UsageTracker } from '../usage/tracker';
import { ACTION_RATIO, estimateMessageTokens } from './defense';

interface SnapshotInput {
  model: string;
  windowTokens: number;
  system: string;
  memory?: string;
  tools: string;
  messages: readonly ModelMessage[];
}

export function buildContextSnapshot(input: SnapshotInput) {
  const { model, windowTokens, system, tools, messages } = input;
  const slices = [
    {
      name: '系统提示',
      icon: '◆',
      color: 35,
      tokens: estimateMessageTokens([{ role: 'system', content: system }]),
    },
    {
      name: '工具定义',
      icon: '◇',
      color: 33,
      tokens: estimateMessageTokens([{ role: 'system', content: tools }]),
    },
    { name: '历史消息', icon: '●', color: 36, tokens: estimateMessageTokens(messages) },
  ];
  // 索引已经包含在 system 里，单独展示时从系统提示里扣除，保证合计不变。
  if (input.memory) {
    const tokens = estimateMessageTokens([{ role: 'system', content: input.memory }]);
    slices[0].tokens -= tokens;
    slices.push({ name: '记忆索引', icon: '◈', color: 34, tokens });
  }
  const usedTokens = slices.reduce((sum, slice) => sum + slice.tokens, 0);
  // 75% 之后是压缩缓冲区。已经被占用的部分不能再算成空闲。
  const threshold = Math.ceil(windowTokens * ACTION_RATIO);
  slices.push(
    { name: '距压缩线', icon: '○', color: 90, tokens: Math.max(0, threshold - usedTokens) },
    {
      name: '剩余缓冲',
      icon: '▢',
      color: 32,
      tokens: Math.max(0, windowTokens - Math.max(threshold, usedTokens)),
    },
  );
  return { model, windowTokens, usedTokens, slices };
}

type ContextSnapshot = ReturnType<typeof buildContextSnapshot>;

function symbol(slice: ContextSnapshot['slices'][number]) {
  return process.stdout.isTTY && !process.env.NO_COLOR
    ? `\x1b[${slice.color}m${slice.icon}\x1b[0m`
    : slice.icon;
}

export function renderContextMatrix({ windowTokens, slices }: ContextSnapshot) {
  // 16 × 16 格。按累计占用换算每段的终点，避免各段单独取整后格数相加不等于 256。
  const cells: string[] = [];
  let total = 0;
  for (const slice of slices) {
    total += slice.tokens;
    const end = Math.min(256, Math.round((total / windowTokens) * 256));
    while (cells.length < end) cells.push(symbol(slice));
  }
  return Array.from({ length: 16 }, (_, row) =>
    cells.slice(row * 16, row * 16 + 16).join(' '),
  ).join('\n');
}

export function renderContextView(snapshot: ContextSnapshot) {
  const { model, usedTokens, windowTokens, slices } = snapshot;
  const percent = (tokens: number) => ((tokens / windowTokens) * 100).toFixed(2) + '%';
  const legend = [
    model,
    `估算 ${usedTokens}/${windowTokens} tokens (${percent(usedTokens)})`,
    '',
    ...slices.map((s) => `${symbol(s)} ${s.name}  ${s.tokens} (${percent(s.tokens)})`),
    '',
    `自动压缩线 ${ACTION_RATIO * 100}%`,
  ];
  return renderContextMatrix(snapshot)
    .split('\n')
    .map((row, i) => row + '   ' + (legend[i] ?? ''))
    .join('\n');
}

export function renderUsageView(tracker: UsageTracker) {
  const t = tracker.totals();
  const hits = Math.round(t.hitRate * 30);
  const lines = [
    `本次运行累计 ${t.steps} 次模型调用 · 缓存优惠模拟${tracker.cacheEnabled ? '开启' : '关闭'}`,
    `普通输入  ${t.inputTokens} tokens`,
    `缓存写入  ${t.cacheWriteTokens} tokens`,
    `缓存读取  ${t.cacheReadTokens} tokens`,
    `模型输出  ${t.outputTokens} tokens`,
    `接口命中率 ${'█'.repeat(hits)}${'░'.repeat(30 - hits)} ${(t.hitRate * 100).toFixed(1)}%`,
  ];
  if (t.cost === null || t.baselineCost === null || t.savedCost === null) {
    lines.push('存在未配置单价的模型，无法估算总费用');
  } else {
    const saved = t.baselineCost ? t.savedCost / t.baselineCost : 0;
    lines.push(
      '参考价估算（美元，非账单）',
      '本次费用  $' + t.cost.toFixed(8),
      '无缓存    $' + t.baselineCost.toFixed(8),
      '节省      $' + t.savedCost.toFixed(8) + ` (${(saved * 100).toFixed(1)}%)`,
    );
  }
  return lines.join('\n');
}
