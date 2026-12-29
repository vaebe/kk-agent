import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Client, Transport } from '@modelcontextprotocol/client';
import { startMcp } from '../src/tools/mcp-client';
import { ToolRegistry } from '../src/tools/registry';

function server(connect: () => Promise<void>) {
  let closed = 0;
  const client = {
    connect,
    async listTools() {
      return { tools: [{ name: 'read', inputSchema: { type: 'object' } }] };
    },
    async close() {
      closed++;
    },
  };
  return {
    create: () => ({ client: client as unknown as Client, transport: {} as Transport }),
    closed: () => closed,
  };
}

test('慢连接不阻塞本地工具和其他服务，失败独立提示，已连接工具可搜索', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'local',
    description: 'local',
    parameters: { type: 'object' },
    execute: async () => 'ok',
  });
  const pending = Promise.withResolvers<void>();
  const slow = server(() => pending.promise);
  const fast = server(async () => {});
  const failed = server(async () => {
    throw new Error('offline');
  });
  const notices: string[] = [];
  const progress: string[] = [];
  startMcp(
    registry,
    (message) => notices.push(message),
    new AbortController().signal,
    (done, total) => progress.push(`${done}/${total}`),
    { slow: slow.create, fast: fast.create, failed: failed.create },
  );
  assert.equal(await registry.toAISDKFormat().local.execute({}), 'ok');
  await setImmediate();
  assert.deepEqual(progress, ['0/3', '1/3', '2/3']);
  assert.deepEqual(notices, ['MCP failed 初始化失败']);
  assert.equal(failed.closed(), 1);
  assert.equal(registry.get('mcp__slow__read'), undefined);
  assert.match(registry.getDeferredToolSummary(), /mcp__fast__read/);
  pending.resolve();
  await setImmediate();
  assert.equal(progress.at(-1), '3/3');
  assert.equal(registry.searchTools('mcp__slow__read').length, 1);
  await registry.closeAllMCP();
  assert.deepEqual([slow.closed(), fast.closed(), failed.closed()], [1, 1, 1]);
});

test('退出时关闭尚未连上的客户端，迟到的响应不会注册工具或通知界面', async () => {
  const registry = new ToolRegistry();
  const pending = Promise.withResolvers<void>();
  const slow = server(() => pending.promise);
  const controller = new AbortController();
  const progress: number[] = [];
  startMcp(
    registry,
    () => assert.fail(),
    controller.signal,
    (done) => progress.push(done),
    { slow: slow.create },
  );
  controller.abort();
  await registry.closeAllMCP();
  pending.resolve();
  await setImmediate();
  assert.equal(slow.closed(), 1);
  assert.deepEqual(registry.getAll(), []);
  assert.deepEqual(progress, [0]);
});
