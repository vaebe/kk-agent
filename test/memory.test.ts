import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';
import { MemoryStore, memoryTypes } from '../src/memory/store';
import { createMemoryTool } from '../src/tools/memory-tools';
import { ToolRegistry } from '../src/tools/registry';
import { createDispatcher } from '../src/commands';
import { UsageTracker } from '../src/usage/tracker';
import { buildContextSnapshot } from '../src/context/view';

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-memory-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new MemoryStore(dir);
  store.init();
  return { dir, store };
}

const entry = { type: 'user', name: '语言偏好', description: '回复语言', content: '优先中文，代码示例用 TypeScript' } as const;

test('同名更新、重启、搜索和删除，提示词只带索引', t => {
  const { dir, store } = setup(t);
  assert.match(store.buildPromptSection(), /暂无记忆/);
  const filename = store.save(entry);
  assert.equal(filename, 'user_语言偏好.md');
  assert.match(store.buildPromptSection(), /回复语言/);
  assert.doesNotMatch(store.buildPromptSection(), /TypeScript/);
  store.save({ ...entry, description: '新描述' });
  const restored = new MemoryStore(dir);
  restored.init();
  assert.equal(restored.list().length, 1);
  assert.equal(restored.search('其他 typescript')[0].filename, filename);
  assert.equal(restored.loadFile(filename), entry.content);
  assert.doesNotMatch(restored.buildPromptSection(), /回复语言/);
  assert.ok(restored.delete(filename));
  assert.equal(restored.loadFile(filename), null);
  assert.doesNotMatch(readFileSync(join(dir, '.memory/MEMORY.md'), 'utf8'), /新描述/);
});

test('通过实际工具注册表执行五种操作，同名不同类型可独立保存', async t => {
  const { store } = setup(t);
  const registry = new ToolRegistry();
  registry.register(createMemoryTool(store));
  const { execute } = registry.toAISDKFormat().memory;
  for (const type of memoryTypes) await execute({ action: 'save', ...entry, type });
  assert.match(await execute({ action: 'list' }), /共 4 条/);
  assert.match(await execute({ action: 'search', query: '中文' }), /user_语言偏好.md/);
  const filename = 'feedback_语言偏好.md';
  assert.equal(await execute({ action: 'read', filename }), entry.content);
  await execute({ action: 'delete', filename });
  assert.equal(store.list().length, 3);
  await assert.rejects(execute({ action: 'search' }));
});

test('拒绝越界访问、符号链接、删除索引和文件名冲突', t => {
  const { dir, store } = setup(t);
  const outside = join(dir, 'outside.md');
  writeFileSync(outside, 'outside');
  symlinkSync(outside, join(dir, '.memory/user_link.md'));
  for (const path of ['../outside.md', outside, 'MEMORY.md', 'user_link.md']) {
    assert.throws(() => store.loadFile(path));
    assert.throws(() => store.delete(path));
  }
  assert.throws(() => store.save({ ...entry, name: 'link' }));
  store.save({ ...entry, name: 'a b' });
  assert.throws(() => store.save({ ...entry, name: 'a-b' }));
  assert.throws(() => store.save({ ...entry, description: 'a\nb' }));
  assert.equal(readFileSync(outside, 'utf8'), 'outside');
});

test('命令本地分发，查询保留大小写，旧的缓存命令依然可用', async t => {
  const { store } = setup(t);
  store.save(entry);
  const tracker = new UsageTracker();
  const log = t.mock.method(console, 'log', () => {});
  const handle = createDispatcher({ tracker, memoryStore: store, showContext() {} });
  assert.ok(await handle('/memory'));
  assert.ok(await handle('/memory search TYPESCRIPT'));
  assert.match(log.mock.calls.at(-1)!.arguments[0], /语言偏好/);
  assert.ok(await handle('/cache off'));
  assert.equal(tracker.cacheEnabled, false);
  assert.equal(await handle('请记住我的偏好'), false);
  assert.equal(tracker.totals().steps, 0);
});

test('较长索引按完整条目截断，记忆不重复占用上下文', t => {
  const { store } = setup(t);
  for (let i = 0; i < 6; i++) store.save({ ...entry, name: '偏好' + i, description: 'x'.repeat(900) });
  const memory = store.buildPromptSection();
  assert.match(memory, /已截断/);
  assert.equal(store.search('偏好').length, 6);
  const input = { model: 'offline', windowTokens: 10000, system: 'system\n' + memory, tools: '', messages: [] };
  const snapshot = buildContextSnapshot({ ...input, memory });
  assert.equal(snapshot.usedTokens, buildContextSnapshot(input).usedTokens);
  assert.ok(snapshot.slices.some(slice => slice.name === '记忆索引' && slice.tokens > 0));
});
