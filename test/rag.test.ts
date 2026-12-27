import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkDocument } from '../src/rag/chunker';
import { createEmbedder, DIMS, embeddingConfig } from '../src/rag/embedder';
import { SqliteVectorStore } from '../src/rag/sqlite-store';
import { createKnowledgeBase } from '../src/rag/knowledge-base';
import { ragContext } from '../src/context/prompt-pipes';
import { createRagTools } from '../src/tools/rag-tools';
import { ToolRegistry } from '../src/tools/registry';
import { createCommands } from '../src/commands';
import { MemoryStore } from '../src/memory/store';
import { UsageTracker } from '../src/usage/tracker';

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'mini-rag-'));
  mkdirSync(join(root, 'docs'));
  const kb = createKnowledgeBase(root, { provider: 'local' });
  t.after(() => {
    kb.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { kb, root, write: (name: string, text: string) => writeFileSync(join(root, name), text) };
}

test('优先按段落拆分，长句不丢字也不拆开 emoji', () => {
  const long = '字'.repeat(1023) + '🙂' + 'a'.repeat(2100);
  const chunks = chunkDocument('开头\r\n\r\n' + long);
  assert.equal(chunks[0], '开头');
  assert.equal(chunks.slice(1).join(''), long);
  assert.ok(
    chunks.every((chunk) => chunk.length <= 1024 && Buffer.from(chunk).toString() === chunk),
  );
  assert.deepEqual(chunkDocument('   '), []);
});

test('SQLite 中英文混合检索，重复内容只展示一次，提示词不含正文', async (t) => {
  const { kb, write } = setup(t);
  const pipe = ragContext(kb);
  assert.equal(pipe(), null);
  write('docs/a.md', '上下文压缩触发条件。阈值为百分之七十五。');
  write('docs/b.md', '上下文压缩触发条件。阈值为百分之七十五。');
  write('docs/c.md', 'PostgreSQL connection timeout');
  await kb.syncDocs();
  await kb.syncDocs();
  assert.equal(kb.status().size, 3);
  assert.match(pipe()!, /docs\/a.md/);
  assert.doesNotMatch(pipe()!, /百分之/);
  const results = await kb.search('上下文压缩');
  assert.equal(results.length, 1);
  assert.equal(results[0].score, 1);
  assert.equal(results[0].keywordScore, 1);
  assert.equal(results[0].vectorScore, 1);
  assert.equal((await kb.search('PostgreSQL "OR" -', 1))[0].source, 'docs/c.md');
  assert.deepEqual(await kb.search('xxxyyyzz'), []);
  assert.deepEqual(await kb.search('!!!'), []);
  await assert.rejects(kb.search('关键词', -1));
});

test('覆盖导入时移除旧片段，重启保留手动导入，删除 docs 后同步清理', async (t) => {
  const { kb, root, write } = setup(t);
  write('docs/a.md', '原文'.repeat(1024) + '\n\n旧版附录');
  write('manual.txt', '网络配置');
  await kb.syncDocs();
  await kb.ingest('manual.txt');
  assert.equal(kb.status().size, 4);
  write('docs/a.md', '新版');
  await kb.syncDocs();
  assert.equal(kb.status().size, 2);
  assert.deepEqual(await kb.search('附录'), []);
  unlinkSync(join(root, 'docs/a.md'));
  const second = createKnowledgeBase(root, { provider: 'local' });
  try {
    await second.syncDocs();
    assert.deepEqual(second.status(), { size: 1, sources: ['manual.txt'] });
    assert.equal((await second.search('网络'))[0].source, 'manual.txt');
  } finally {
    second.close();
  }
});

test('三张表写入中途异常时回滚，原文、向量和关键词仍能查询', () => {
  const store = new SqliteVectorStore(':memory:');
  try {
    const vector = Array(DIMS).fill(1);
    store.replace('test', 'old', ['original'], [vector]);
    assert.throws(() => store.replace('test', 'new', ['first', 'second'], [vector, [1]]));
    assert.equal(store.vectorSearch(vector, 1)[0].text, 'original');
    assert.equal(store.keywordSearch(['original'], 1)[0].text, 'original');
    assert.equal(store.keywordSearch(['first'], 1).length, 0);
  } finally {
    store.close();
  }
});

test('终端和模型共用一个知识库，路径保留空格，拒绝越界和非文本文件', async (t) => {
  const { kb, root, write } = setup(t);
  const registry = new ToolRegistry();
  registry.register(...createRagTools(kb));
  const tools = registry.toAISDKFormat();
  const commands = createCommands({
    kb,
    memoryStore: new MemoryStore(root),
    tracker: new UsageTracker(),
    showContext() {},
  });
  t.mock.method(console, 'log', () => {});
  assert.match(await tools.rag_search.execute({ query: 'abc' }), /为空/);
  write('My Notes.txt', 'SQLite project');
  assert.equal(await commands.dispatch('ingest My Notes.txt'), 'handled');
  write('Quoted File.md', 'quoted example');
  assert.equal(await commands.dispatch('/ingest "Quoted File.md"'), 'handled');
  assert.ok(kb.status().sources.includes('Quoted File.md'));
  assert.equal(await commands.dispatch('/rag'), 'handled');
  assert.match(await tools.rag_search.execute({ query: 'sqlite' }), /My Notes.txt #1/);
  assert.match(await tools.rag_ingest.execute({ path: 'My Notes.txt' }), /跳过/);
  write('config.bin', 'abc');
  await assert.rejects(kb.ingest('config.bin'));
  symlinkSync(join(import.meta.dirname, '../README.md'), join(root, 'link.md'));
  await assert.rejects(kb.ingest('link.md'));
});

test('百炼适配器分批请求、还原响应顺序并缓存重复文本，切换模式隔离索引', async (t) => {
  const { root, kb, write } = setup(t);
  const calls: number[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { input, dimensions } = JSON.parse(String(init.body));
    assert.equal(dimensions, DIMS);
    calls.push(input.length);
    return Response.json({
      data: input
        .map((s: string, index: number) => ({ index, embedding: Array(DIMS).fill(Number(s) || 1) }))
        .reverse(),
    });
  });
  const embed = createEmbedder({ provider: 'dashscope', apiKey: 'offline' });
  const texts = Array.from({ length: 12 }, (_, i) => String(i + 1));
  const vectors = await embed([...texts, '1']);
  assert.deepEqual(
    vectors.map((v) => v[0]),
    [...texts.map(Number), 1],
  );
  await embed(texts);
  assert.deepEqual(calls, [10, 2]);
  write('demo.md', '汽车');
  await kb.ingest('demo.md');
  const remote = createKnowledgeBase(root, { provider: 'dashscope', apiKey: 'offline' });
  try {
    assert.equal(remote.status().size, 0);
    await remote.ingest('demo.md');
    assert.equal((await remote.search('轿车'))[0].text, '汽车');
  } finally {
    remote.close();
  }
});

test('默认使用 Ollama，显式选择优先于百炼密钥，配置错误直接提示', () => {
  assert.equal(embeddingConfig({}).provider, 'ollama');
  assert.equal(embeddingConfig({ DASHSCOPE_API_KEY: 'offline' }).provider, 'dashscope');
  assert.deepEqual(
    embeddingConfig({ EMBEDDING_PROVIDER: 'ollama', DASHSCOPE_API_KEY: 'offline' }),
    { provider: 'ollama' },
  );
  assert.equal(embeddingConfig({ EMBEDDING_PROVIDER: 'local' }).provider, 'local');
  assert.throws(() => embeddingConfig({ EMBEDDING_PROVIDER: 'dashscope' }), /DASHSCOPE_API_KEY/);
  assert.throws(() => embeddingConfig({ EMBEDDING_PROVIDER: 'typo' }), /EMBEDDING_PROVIDER/);
});

test('Ollama 批量向量保持顺序，独立索引允许零关键词的语义命中', async (t) => {
  const { root, kb, write } = setup(t);
  const requests: string[][] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/embed');
    const { input, dimensions, model } = JSON.parse(String(init.body));
    assert.equal(model, 'qwen3-embedding:4b');
    assert.equal(dimensions, 128);
    requests.push(input);
    return Response.json({
      embeddings: input.map((s: string) => Array(DIMS).fill(s === '蛋糕' ? -1 : 1)),
    });
  });
  write('cars.md', '汽车维修');
  await kb.ingest('cars.md');
  const config = embeddingConfig({});
  const embed = createEmbedder(config);
  const vectors = await embed(['汽车维修', '蛋糕', '汽车维修']);
  assert.deepEqual(
    vectors.map((v) => v[0]),
    [1, -1, 1],
  );
  await embed(['蛋糕']);
  assert.deepEqual(requests, [['汽车维修', '蛋糕']]);
  const ollama = createKnowledgeBase(root, config);
  try {
    assert.equal(ollama.status().size, 0);
    await ollama.ingest('cars.md');
    const [hit] = await ollama.search('轿车保养');
    assert.equal(hit.keywordScore, 0);
    assert.equal(hit.text, '汽车维修');
    assert.deepEqual(await kb.search('轿车保养'), []);
  } finally {
    ollama.close();
  }
});

test('Ollama 返回错误维度或服务断开时不覆盖旧文档，也不切换到云端', async (t) => {
  const { root, write } = setup(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:11434\//);
    calls++;
    if (calls === 2) return Response.json({ embeddings: [[1]] });
    if (calls === 3) throw new Error('offline');
    return Response.json({ embeddings: [Array(DIMS).fill(1)] });
  });
  const kb = createKnowledgeBase(root, { provider: 'ollama' });
  try {
    write('doc.md', '原始文档');
    await kb.ingest('doc.md');
    write('doc.md', '更新后');
    await assert.rejects(kb.ingest('doc.md'), /128 维/);
    await assert.rejects(kb.ingest('doc.md'), /本机 Ollama/);
    assert.equal((await kb.search('原始'))[0].text, '原始文档');
    assert.equal(calls, 4);
  } finally {
    kb.close();
  }
});
