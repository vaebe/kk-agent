import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test, { type TestContext } from 'node:test';
import { MemoryStore, memoryTypes } from '../src/memory/store';
import { createMemoryTool } from '../src/tools/memory-tools';
import { ToolRegistry } from '../src/tools/registry';
import { createCommands } from '../src/commands';
import { UsageTracker } from '../src/usage/tracker';
import { buildContextSnapshot } from '../src/context/view';

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-memory-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new MemoryStore(dir);
  store.init();
  return { dir, store };
}

const entry = {
  type: 'user',
  name: '语言偏好',
  description: '回复语言',
  content: '优先中文，代码示例用 TypeScript',
} as const;

test('同名更新、重启、搜索和删除，提示词只带索引', (t) => {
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
  const [hit] = restored.search('其他 typescript');
  assert.equal(hit.entry.filename, filename);
  assert.ok(hit.score > 0);
  assert.equal(restored.loadFile(filename), entry.content);
  assert.doesNotMatch(restored.buildPromptSection(), /回复语言/);
  assert.ok(restored.delete(filename));
  assert.equal(restored.loadFile(filename), null);
  assert.doesNotMatch(readFileSync(join(dir, '.memory/MEMORY.md'), 'utf8'), /新描述/);
});

test('通过实际工具注册表执行六种操作，同名不同类型可独立保存', async (t) => {
  const { store } = setup(t);
  const registry = new ToolRegistry();
  registry.register(createMemoryTool(store));
  const { execute } = registry.toAISDKFormat().memory;
  for (const type of memoryTypes) await execute({ action: 'save', ...entry, type });
  assert.match(await execute({ action: 'list' }), /共 4 条/);
  assert.match(await execute({ action: 'search', query: '中文' }), /score=.+user_语言偏好.md/);
  const report = await execute({ action: 'lint' });
  assert.match(report, /4 条有警告/);
  assert.match(report, /duplicate_name/);
  assert.match(report, /内容预览：优先中文/);
  const filename = 'feedback_语言偏好.md';
  assert.equal(await execute({ action: 'read', filename }), entry.content);
  await execute({ action: 'delete', filename });
  assert.equal(store.list().length, 3);
  await assert.rejects(execute({ action: 'search' }));
});

test('拒绝越界访问、符号链接、删除索引和文件名冲突', (t) => {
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

test('命令本地分发，查询保留大小写，旧的缓存命令依然可用', async (t) => {
  const { store } = setup(t);
  store.save(entry);
  const tracker = new UsageTracker();
  const log = t.mock.method(console, 'log', () => {});
  const commands = createCommands({ tracker, memoryStore: store, showContext() {} });
  assert.equal(await commands.dispatch('/memory'), 'handled');
  assert.equal(await commands.dispatch('/memory search TYPESCRIPT'), 'handled');
  assert.match(log.mock.calls.at(-1)!.arguments[0], /语言偏好/);
  assert.equal(await commands.dispatch('/cache off'), 'handled');
  assert.equal(tracker.cacheEnabled, false);
  assert.equal(await commands.dispatch('请记住我的偏好'), 'chat');
  assert.equal(tracker.totals().steps, 0);
});

test('较长索引按完整条目截断，记忆不重复占用上下文', (t) => {
  const { store } = setup(t);
  for (let i = 0; i < 6; i++)
    store.save({ ...entry, name: '偏好' + i, description: 'x'.repeat(900) });
  const memory = store.buildPromptSection();
  assert.match(memory, /已截断/);
  assert.equal(store.search('偏好').length, 5);
  assert.equal(store.search('偏好', 6).length, 6);
  const omitted = store.list().find((e) => !memory.includes(e.filename))!;
  assert.equal(store.search(omitted.name)[0].entry.filename, omitted.filename);
  const input = {
    model: 'offline',
    windowTokens: 10000,
    system: 'system\n' + memory,
    tools: '',
    messages: [],
  };
  const snapshot = buildContextSnapshot({ ...input, memory });
  assert.equal(snapshot.usedTokens, buildContextSnapshot(input).usedTokens);
  assert.ok(snapshot.slices.some((slice) => slice.name === '记忆索引' && slice.tokens > 0));
});

test('读取正文只更新 lastReadAt，写入时间和完整内容保留', (t) => {
  const { dir, store } = setup(t);
  const clock = t.mock.method(Date, 'now', () => 1000);
  const content = '步骤'.repeat(2500);
  const filename = store.save({ ...entry, content });

  clock.mock.mockImplementation(() => 2000);
  assert.match(store.loadFile(filename)!, /已截断/);
  const [saved] = new MemoryStore(dir).list();
  assert.equal(saved.lastWriteAt, 1000);
  assert.equal(saved.lastReadAt, 2000);
  assert.equal(saved.content, content);
});

test('保存和更新重新计算期限，列出、搜索、体检和读取索引不刷新时间', async (t) => {
  const { dir, store } = setup(t);
  const now = Date.now();
  const before = now - 31 * 86400000;
  const clock = t.mock.method(Date, 'now', () => before);
  const project = { ...entry, type: 'project', content: '旧入口在 src/legacy/auth.ts' } as const;
  const filename = store.save(project);
  const path = join(dir, '.memory', filename);
  const raw = readFileSync(path, 'utf8');
  const log = t.mock.method(console, 'log', () => {});
  const commands = createCommands({
    memoryStore: store,
    tracker: new UsageTracker(),
    showContext() {},
  });
  clock.mock.mockImplementation(() => now);
  assert.equal(await commands.dispatch('/memory'), 'handled');
  assert.match(log.mock.calls.at(-1)!.arguments[0], /⚠️ .*project_语言偏好.md/);
  assert.equal(await commands.dispatch('/lint'), 'handled');
  const report = log.mock.calls.at(-1)!.arguments[0];
  assert.match(report, /stale_path.*src\/legacy\/auth.ts/);
  assert.match(report, /never_used/);
  assert.doesNotMatch(report, /内容预览/);
  assert.equal(await commands.dispatch('搜记忆 Legacy'), 'handled');
  assert.match(log.mock.calls.at(-1)!.arguments[0], /score=/);
  await createMemoryTool(store).execute({ action: 'lint' });
  store.buildPromptSection();
  assert.equal(readFileSync(path, 'utf8'), raw);
  store.save({ ...project, content: '上线前由团队确认' });
  const [updated] = store.list();
  assert.equal(updated.lastReadAt, now);
  assert.equal(updated.lastWriteAt, now);
  assert.equal(await commands.dispatch('lint'), 'handled');
  assert.match(log.mock.calls.at(-1)!.arguments[0], /没有发现问题/);
});

test('/dream 把整理要求交给普通对话循环，命令本身不删记忆', async (t) => {
  const { store } = setup(t);
  store.save({ ...entry, content: '旧入口 src/legacy/auth.ts' });
  const prompts: string[] = [];
  const commands = createCommands({
    memoryStore: store,
    tracker: new UsageTracker(),
    showContext() {},
  });
  assert.equal(
    await commands.dispatch('/dream', async (prompt) => {
      prompts.push(prompt);
    }),
    'handled',
  );
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /memory lint/);
  assert.match(prompts[0], /save.*delete/);
  assert.equal(store.list().length, 1);
});
