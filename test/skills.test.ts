import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createCommands } from '../src/commands';
import { MemoryStore } from '../src/memory/store';
import { SkillLoader } from '../src/skills/loader';
import { UsageTracker } from '../src/usage/tracker';

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agent-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const loader = new SkillLoader(root);
  const active = new Set<string>();
  const section = () => loader.buildPromptSection(active);

  function writeSkill(name: string, markdown: string) {
    const dir = join(root, '.skills', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), markdown);
  }

  // 记录发起对话那一刻的用户消息和系统提示，离线检查激活顺序。
  const turns: { prompt: string; section: string | null }[] = [];
  function register() {
    loader.load();
    const commands = createCommands({
      tracker: new UsageTracker(),
      memoryStore: new MemoryStore(root),
      showContext() {},
      skills: { loader, active },
    });
    const handle = (input: string) =>
      commands.dispatch(input, async (prompt) => {
        turns.push({ prompt, section: section() });
      });
    return { commands, handle };
  }
  return { loader, writeSkill, section, register, turns };
}

const review = `---
name: review
description: "审查代码"
when_to_use: '用户要求检查变更时'
---
先看改动，再逐文件检查。`;

test('用目录名查找技能，未激活时只展示简介和适用场景', (t) => {
  const { loader, writeSkill, section } = setup(t);
  assert.deepEqual(loader.load(), []);
  assert.equal(section(), null);
  writeSkill('code-review', review);
  assert.equal(loader.load().length, 1);
  assert.equal(loader.get('code-review')?.whenToUse, '用户要求检查变更时');
  assert.match(section()!, /code-review.*审查代码.*用户要求检查变更时/);
  assert.doesNotMatch(section()!, /先看改动/);
});

test('可以同时激活多份技能，卸载其中一份不影响另一份，管理命令不调用模型', async (t) => {
  const { writeSkill, section, register, turns } = setup(t);
  writeSkill('code-review', review);
  writeSkill('research', '列出资料来源。');
  const { handle } = register();
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  for (const command of ['/skill', '/skill list', 'skill list']) {
    output.length = 0;
    assert.equal(await handle(command), 'handled');
    assert.match(output.join('\n'), /code-review/);
  }
  assert.equal(await handle('/skill load code-review'), 'handled');
  assert.equal(await handle('/skill load research'), 'handled');
  assert.match(section()!, /先看改动/);
  assert.match(section()!, /列出资料来源/);
  assert.equal(await handle('/skill unload code-review'), 'handled');
  assert.doesNotMatch(section()!, /先看改动/);
  assert.match(section()!, /列出资料来源/);
  assert.equal(turns.length, 0);
});

test('只有带斜杠的快捷命令才激活技能，并把正文和用户要求一起发给模型一次', async (t) => {
  const { writeSkill, register, turns, section } = setup(t);
  writeSkill('code-review', review);
  const { handle } = register();
  assert.equal(await handle('code-review 查看 src/rag'), 'chat');
  assert.doesNotMatch(section()!, /先看改动/);
  assert.equal(await handle('/code-review 查看 src/rag'), 'handled');
  assert.equal(turns.length, 1);
  assert.match(turns[0].section!, /先看改动/);
  assert.match(turns[0].prompt, /先看改动/);
  assert.match(turns[0].prompt, /查看 src\/rag/);
});

test('重名时保留内置命令和别名，帮助、列表与提示词指向可用入口，补全跟随激活状态', async (t) => {
  const { writeSkill, register, section, turns } = setup(t);
  writeSkill('help', review);
  writeSkill('搜记忆', review);
  writeSkill('skill', review);
  const { commands, handle } = register();
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  assert.equal(commands.list().filter((c) => c.name === 'help').length, 1);
  assert.ok(!commands.list().some((c) => c.name === '搜记忆'));
  assert.match(section()!, /\/skill load help — 审查代码/);
  assert.match(section()!, /\/skill load 搜记忆 — 审查代码/);
  assert.match(section()!, /\/skill load skill — 审查代码/);
  for (const input of ['/help', '/skill']) {
    output.length = 0;
    assert.equal(await handle(input), 'handled');
    assert.match(output.join('\n'), /\/skill load help/);
  }
  assert.equal(await handle('skill load help'), 'chat');
  assert.equal((await commands.complete('skill', 'load he'))[0].value, 'load help');
  assert.equal(await handle('/skill load help'), 'handled');
  assert.deepEqual(await commands.complete('skill', 'load he'), []);
  assert.equal((await commands.complete('skill', 'unload '))[0].value, 'unload help');
  assert.match(section()!, /先看改动/);
  assert.equal(turns.length, 0);
});
