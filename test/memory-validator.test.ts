import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { MemoryEntry } from '../src/memory/store';
import { extractPaths, lintAll, validateEntry } from '../src/memory/validator';

const now = Date.UTC(2026, 0, 1);
const day = 24 * 60 * 60 * 1000;
const entry: MemoryEntry = {
  type: 'project',
  name: '部署流程',
  description: '部署步骤',
  content: '先人工确认',
  filename: 'project_部署流程.md',
  lastWriteAt: now,
  lastReadAt: now,
};

test('从记忆正文提取文件路径，相同的路径只检查一次', () => {
  const paths = extractPaths(
    '入口 src/api.ts，部署用 scripts/deploy.sh，修改 src/api.ts 前先看 README.md。',
  );
  assert.deepEqual(paths, ['src/api.ts', 'scripts/deploy.sh', 'README.md']);
});

test('体检从项目目录查相对路径，同时支持绝对路径，只报告缺失的文件', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lint-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/index.ts'), '');
  const config = join(dir, 'config.json');
  writeFileSync(config, '{}');
  const content = `入口 src/index.ts，配置 ${config}，之前是 src/legacy/auth.ts`;
  const issues = validateEntry({ ...entry, content }, dir, now);
  assert.deepEqual(
    issues.map((issue) => issue.kind),
    ['stale_path'],
  );
  assert.ok(issues[0].message.includes('src/legacy/auth.ts'));
});

test('四类记忆各自计算最后读取时间，刚好达到期限时不提醒', () => {
  const limits = { user: 365, feedback: 90, project: 30, reference: 14 } as const;
  for (const type of Object.keys(limits) as MemoryEntry['type'][]) {
    const memory = {
      ...entry,
      type,
      lastWriteAt: now - 400 * day,
      lastReadAt: now - limits[type] * day,
    };
    assert.deepEqual(validateEntry(memory, '.', now), []);
    const issues = validateEntry(memory, '.', now + 1);
    assert.deepEqual(
      issues.map((issue) => issue.kind),
      ['never_used'],
    );
    assert.ok(issues[0].message.includes(String(limits[type])));
  }
});

test('同时报告过期和重名，跨类型同名双方都会收到提醒，略过健康记忆', () => {
  const old = { ...entry, lastReadAt: now - 31 * day, lastWriteAt: now - 31 * day };
  const other = { ...entry, type: 'user', filename: 'user_部署流程.md' } as const;
  const healthy = { ...entry, name: '升级流程', filename: 'project_升级流程.md' };
  const reports = lintAll([old, other, healthy], '.', now);
  assert.deepEqual(
    reports.map((r) => r.entry.filename),
    [old.filename, other.filename],
  );
  assert.deepEqual(
    reports.map((r) => r.issues.map((issue) => issue.kind)),
    [['never_used', 'duplicate_name'], ['duplicate_name']],
  );
});
