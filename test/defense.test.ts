import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelMessage, ToolResultPart } from 'ai';
import { truncateToolResults, ttlPrune } from '../src/context/defense';
import { truncateResult } from '../src/tools/registry';

function result(id: string, value: string, type: 'text' | 'error-text' = 'text'): ToolResultPart {
  return { type: 'tool-result', toolName: 'read_file', toolCallId: id, output: { type, value } };
}

function outputs(messages: ModelMessage[]) {
  const first = messages[0];
  assert.equal(first.role, 'tool');
  return first.content.filter((part) => part.type === 'tool-result').map((part) => part.output);
}

test('单条限制包含省略提示，工具执行和历史恢复都保留首尾', () => {
  const value = 'HEAD' + 'a'.repeat(5000) + 'TAIL';
  const { messages } = truncateToolResults([{ role: 'tool', content: [result('a', value)] }], {
    maxSingleResult: 100,
    contextBudgetChars: 1000,
  });
  const [output] = outputs(messages);
  assert.equal(output.type, 'text');
  for (const text of [output.value, truncateResult(value, 100)]) {
    assert.ok(text.length <= 100);
    assert.match(text, /^HEAD.*TAIL$/s);
  }
});

test('同一步的成功、错误和审批分别处理，历史不变', () => {
  const error = result('b', 'EACCES', 'error-text');
  const approval = { type: 'tool-approval-response', approvalId: 'c', approved: false } as const;
  const history: ModelMessage[] = [{ role: 'tool', content: [result('a', 'ok'), error, approval] }];
  const before = structuredClone(history);
  const { messages } = ttlPrune(history, new Map([[0, Date.now() - 660_000]]));
  const [output] = outputs(messages);
  assert.equal(output.type, 'text');
  assert.match(output.value, /expired/);
  assert.deepEqual(outputs(messages)[1], error.output);
  assert.deepEqual(messages[0].content[2], approval);
  assert.deepEqual(history, before);
});

test('预算清理按结果从旧到新，保留错误，计入工具入参及占位符', () => {
  const error = result('error', '命令执行失败 (exit 1):' + 'a'.repeat(80));
  const old = result('old', 'a'.repeat(100));
  const recent = result('recent', 'b'.repeat(100));
  const messages: ModelMessage[] = [
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: 'old', toolName: 'read_file', input: 'x'.repeat(100) },
      ],
    },
    { role: 'tool', content: [error, old, recent] },
  ];
  const limited = truncateToolResults(messages, { maxSingleResult: 1000, contextBudgetChars: 350 });
  assert.equal(limited.compacted, 1);
  const parts = outputs(limited.messages.slice(1));
  assert.deepEqual(parts[0], error.output);
  assert.deepEqual(parts[2], recent.output);
  const tight = truncateToolResults(messages, { maxSingleResult: 1000, contextBudgetChars: 310 });
  assert.equal(tight.compacted, 2);
});
