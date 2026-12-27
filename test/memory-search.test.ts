import assert from 'node:assert/strict';
import test from 'node:test';
import { bm25Search } from '../src/memory/search';
import type { MemoryEntry } from '../src/memory/store';

function memory(name: string, description: string, content: string): MemoryEntry {
  return {
    type: 'project',
    name,
    description,
    content,
    filename: `project_${name}.md`,
    lastReadAt: 0,
    lastWriteAt: 0,
  };
}

test('记忆搜索按中文单字和完整英文词匹配，忽略大小写和标点', () => {
  const entry = memory('部署', '服务', '使用 Vue_3');
  assert.equal(bm25Search([entry], '署')[0].entry, entry);
  assert.equal(bm25Search([entry], '其他，VUE_3！')[0].entry, entry);
  assert.deepEqual(bm25Search([entry], 'vue'), []);
  assert.deepEqual(bm25Search([entry], ' ！？'), []);
  assert.deepEqual(bm25Search([], '部署'), []);
});

test('长度相同时，关键词在名称、摘要、正文中的权重依次降低', () => {
  const title = memory('pnpm', 'manager', 'install');
  const summary = memory('tools', 'pnpm', 'install');
  const body = memory('setup', 'manager', 'pnpm');
  const hits = bm25Search([body, summary, title], 'pnpm');
  assert.deepEqual(
    hits.map((hit) => hit.entry),
    [title, summary, body],
  );
  assert.ok(hits[0].score > hits[1].score && hits[1].score > hits[2].score);
});

test('BM25 优先匹配少见词，命中次数相同时更偏向短记忆', () => {
  const rare = memory('one', 'tool', 'vite');
  const common = memory('two', 'tool', 'build');
  const long = memory('three', 'tool', 'build the entire project');
  const hits = bm25Search([long, common, rare], 'build vite');
  assert.deepEqual(
    hits.map((hit) => hit.entry),
    [rare, common, long],
  );
});

test('默认只取前五条，传入 topK 可以调整返回数量', () => {
  const entries = Array.from({ length: 6 }, (_, i) => memory(String(i), 'tool', 'git'));
  assert.equal(bm25Search(entries, 'git').length, 5);
  assert.equal(bm25Search(entries, 'git', 6).length, 6);
  assert.deepEqual(bm25Search(entries, 'git', 0), []);
});
