import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenAI } from '@ai-sdk/openai';
import type { ModelMessage } from 'ai';
import { UsageTracker } from '../src/usage/tracker';
import type { AgentEvent } from '../src/agent/events';
import { agentLoop } from '../src/agent/loop';
import { Conversation } from '../src/context/conversation';
import { TokenTracker } from '../src/context/defense';
import { ToolRegistry } from '../src/tools/registry';

test('同一轮第二步发送截断结果，存档保持原样，usage 逐步校准', async () => {
  const requests: string[] = [];
  const model = createOpenAI({
    apiKey: 'offline',
    fetch: async (_, init) => {
      requests.push(String(init?.body));
      const first = requests.length === 1;
      const delta = first
        ? {
            tool_calls: [
              {
                index: 0,
                type: 'function',
                id: 'a',
                function: { name: 'read_file', arguments: '{}' },
              },
            ],
          }
        : { content: 'ok' };
      const chunks = [
        { choices: [{ index: 0, delta, finish_reason: null }] },
        {
          choices: [{ index: 0, delta: {}, finish_reason: first ? 'tool_calls' : 'stop' }],
          usage: {
            ...(first
              ? { prompt_tokens_details: { cached_tokens: 20 } }
              : { prompt_cache_hit_tokens: 150 }),
            prompt_tokens: first ? 50 : 200,
            completion_tokens: 10,
            total_tokens: first ? 60 : 210,
          },
        },
      ];
      return new Response(
        chunks.map((x) => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    },
  }).chat('offline');
  const registry = new ToolRegistry();
  const value = 'a'.repeat(600) + 'middle' + 'b'.repeat(600);
  registry.register({
    name: 'read_file',
    description: 'read',
    parameters: { type: 'object', properties: {} },
    execute: async () => value,
  });
  const saved: ModelMessage[] = [];
  const tracker = new TokenTracker(1000);
  const conversation = new Conversation({ appendAll: (items) => saved.push(...items) }, tracker);
  conversation.append([{ role: 'user', content: 'read' }]);
  const budget = { used: 0, limit: 5000 };
  const usage = new UsageTracker();
  const events: AgentEvent[] = [];
  await agentLoop(model, registry, conversation, 'system', budget, usage, {
    emit: (event) => events.push(event),
  });
  assert.deepEqual(
    events.map((e) => e.type),
    ['step', 'tool-start', 'tool-end', 'usage', 'step', 'notice', 'text', 'usage'],
  );
  assert.deepEqual(events[1], { type: 'tool-start', id: 'a', name: 'read_file', input: {} });
  assert.deepEqual(events[2], { type: 'tool-end', id: 'a', output: value, failed: false });
  assert.equal(usage.totals().steps, 2);
  assert.equal(usage.totals().cacheReadTokens, 170);
  assert.equal(usage.totals().inputTokens, 80);
  assert.equal(requests.length, 2);
  assert.match(requests[1], /已截断/);
  assert.doesNotMatch(requests[1], /middle/);
  assert.deepEqual(
    saved.map((m) => m.role),
    ['user', 'assistant', 'tool', 'assistant'],
  );
  assert.ok(JSON.stringify(saved).includes(value));
  assert.equal(budget.used, 270);
  assert.equal(tracker.estimatedTokens, 201);
});

test('恢复旧记录后，只有达到 75% 才发起摘要，后续请求复用摘要', async () => {
  let calls = 0;
  const model = createOpenAI({
    apiKey: 'offline',
    fetch: async () => {
      calls++;
      return Response.json({
        choices: [
          { index: 0, message: { role: 'assistant', content: '短摘要' }, finish_reason: 'stop' },
        ],
        usage: {
          prompt_tokens: 800,
          prompt_cache_hit_tokens: 400,
          completion_tokens: 10,
          total_tokens: 810,
        },
      });
    },
  }).chat('offline');
  const history: ModelMessage[] = Array.from({ length: 8 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: i ? 'ok' : 'x'.repeat(1400),
  }));
  const tracker = new TokenTracker(1000);
  const conversation = new Conversation(
    { appendAll() {} },
    tracker,
    history.map((message) => ({ type: 'message', message, timestamp: new Date().toISOString() })),
  );
  await conversation.prepare(model, '', '');
  assert.equal(calls, 0);
  tracker.updateFromAPI(750);
  const usage = new UsageTracker();
  const prepared = await conversation.prepare(model, '', '', usage);
  assert.equal(usage.totals().steps, 1);
  assert.equal(usage.totals().cacheReadTokens, 400);
  assert.equal(prepared.usedTokens, 810);
  assert.equal(prepared.messages.length, 7);
  assert.match(String(prepared.messages[0].content), /短摘要/);
  await conversation.prepare(model, '', '');
  assert.equal(calls, 1);
});

test('会话恢复沿用写入时间，区分 1、7、12 分钟前的输出，不重复修剪', async () => {
  const entries = [1, 7, 12].map((minutes, i) => ({
    type: 'message' as const,
    timestamp: new Date(Date.now() - minutes * 60_000).toISOString(),
    message: {
      role: 'tool' as const,
      content: [
        {
          type: 'tool-result' as const,
          toolCallId: String(i),
          toolName: 'read_file',
          output: { type: 'text' as const, value: 'x'.repeat(3000) },
        },
      ],
    },
  }));
  const tracker = new TokenTracker();
  const conversation = new Conversation(
    { appendAll: () => assert.fail('禁止将修剪结果写回会话') },
    tracker,
    entries,
  );
  const model = createOpenAI({
    apiKey: 'offline',
    fetch: async () => {
      throw Error('unexpected request');
    },
  }).chat('offline');
  const first = await conversation.prepare(model, '', '');
  assert.deepEqual(first.messages[0], entries[0].message);
  assert.match(JSON.stringify(first.messages[1]), /soft pruned/);
  assert.match(JSON.stringify(first.messages[2]), /expired/);
  const tokens = tracker.estimatedTokens;
  const next = await conversation.prepare(model, '', '');
  assert.deepEqual(next.messages, first.messages);
  assert.equal(tracker.estimatedTokens, tokens);
  assert.equal(entries[2].message.content[0].output.value.length, 3000);
});

test('取消进行中的模型请求，不重试、不写入半轮回复、不计成功步数', async () => {
  const controller = new AbortController();
  let requests = 0;
  const model = createOpenAI({
    apiKey: 'offline',
    fetch: async (_, init) => {
      requests++;
      const signal = init!.signal!;
      return new Promise<Response>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        controller.abort();
      });
    },
  }).chat('offline');
  const history = new Conversation({ appendAll() {} }, new TokenTracker());
  history.append([{ role: 'user', content: '测试取消' }]);
  const usage = new UsageTracker();
  await assert.rejects(
    agentLoop(model, new ToolRegistry(), history, 'system', { used: 0, limit: 5000 }, usage, {
      signal: controller.signal,
    }),
    { name: 'AbortError' },
  );
  assert.equal(requests, 1);
  assert.equal(history.history.length, 1);
  assert.equal(usage.totals().steps, 0);
});

test('取消重试等待后不再发送第二次模型请求', async () => {
  const controller = new AbortController();
  let requests = 0;
  const model = createOpenAI({
    apiKey: 'offline',
    fetch: async () => {
      requests++;
      throw new Error('fetch failed');
    },
  }).chat('offline');
  const history = new Conversation({ appendAll() {} }, new TokenTracker());
  history.append([{ role: 'user', content: '测试重试' }]);
  await assert.rejects(
    agentLoop(model, new ToolRegistry(), history, 'system', { used: 0, limit: 5000 }, undefined, {
      signal: controller.signal,
      emit(event) {
        if (event.type === 'retry') controller.abort();
      },
    }),
    { name: 'AbortError' },
  );
  assert.equal(requests, 1);
});
