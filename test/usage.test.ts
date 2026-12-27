import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { normalizeUsage, UsageTracker } from '../src/usage/tracker';
import {
  buildContextSnapshot,
  renderContextMatrix,
  renderContextView,
  renderUsageView,
} from '../src/context/view';

test('普通输入、缓存读写分别计价，关闭模拟只影响之后的费用', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mini-usage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'usage', 'today.jsonl');
  const tracker = new UsageTracker(path);
  const usage = normalizeUsage({
    inputTokens: 1000,
    outputTokens: 100,
    totalTokens: 1100,
    inputTokenDetails: { noCacheTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 100 },
    outputTokenDetails: { textTokens: 100, reasoningTokens: 0 },
  });
  assert.equal(usage.inputTokens, 100);
  const first = tracker.record('deepseek-v4.1-flash-1017', usage);
  assert.equal(first.cost, 184.8 / 1e6);
  assert.equal(first.baselineCost, 420 / 1e6);
  tracker.cacheEnabled = false;
  const second = tracker.record('deepseek-v4.1-flash-1017', usage);
  assert.equal(second.cost, first.baselineCost);
  assert.equal(tracker.totals().hitRate, 0.8);
  assert.match(renderUsageView(tracker), /0\.00023520/);
  assert.deepEqual(
    readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
    [first, second],
  );
});

test('无记录和未知模型不产生虚假费用', () => {
  const tracker = new UsageTracker();
  assert.doesNotMatch(renderUsageView(tracker), /NaN|Infinity/);
  tracker.record('no-price', {
    inputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 1,
  });
  assert.equal(tracker.totals().cost, null);
  assert.match(renderUsageView(tracker), /未配置单价/);
});

test('上下文矩阵固定 16×16，按当前 75% 阈值分配缓冲区，超限不显示负数', () => {
  for (const length of [0, 1000, 3000, 5000]) {
    const snapshot = buildContextSnapshot({
      model: 'offline',
      windowTokens: 1000,
      system: '',
      tools: '',
      messages: [{ role: 'user', content: 'x'.repeat(length) }],
    });
    const rows = renderContextMatrix(snapshot).split('\n');
    assert.equal(rows.length, 16);
    assert.ok(rows.every((row) => row.split(' ').length === 16));
    assert.equal(snapshot.slices[3].tokens, Math.max(0, 750 - snapshot.usedTokens));
    assert.ok(snapshot.slices.every((slice) => slice.tokens >= 0));
    assert.match(renderContextView(snapshot), /75%/);
  }
});

test('四个新增模型按各自每百万 token 的参考价计费', () => {
  for (const [model, input, read, output] of [
    ['qwen4-max', 1.5, 0.075, 4.5],
    ['glm-5.4', 1.4, 0.28, 4.4],
    ['kimi-k3.1-pro', 2, 0.2, 10],
    ['deepseek-v4.1-flash-1214', 0.3, 0.006, 1.2],
  ] as const) {
    const tracker = new UsageTracker();
    const empty = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
    assert.equal(tracker.record(model, { ...empty, inputTokens: 1e6 }).cost, input);
    assert.equal(tracker.record(model, { ...empty, cacheReadTokens: 1e6 }).cost, read);
    assert.equal(tracker.record(model, { ...empty, outputTokens: 1e6 }).cost, output);
  }
});
