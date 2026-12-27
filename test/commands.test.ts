import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApplication } from '../src/application';
import { createCommands } from '../src/commands';
import { MemoryStore } from '../src/memory/store';
import { SessionStore } from '../src/session/store';
import { UsageTracker } from '../src/usage/tracker';

test('新命令一次注册即可执行、查看帮助和补全，名称或别名冲突时不留下半条命令', async () => {
  const output: string[] = [];
  const commands = createCommands({
    tracker: new UsageTracker(),
    memoryStore: new MemoryStore(),
    showContext() {},
    log: (message) => output.push(message),
  });
  const demo = {
    name: 'demo',
    description: '测试命令',
    aliases: ['示例'],
    argument: { kind: 'word' as const, label: '选项', choices: ['on', 'off'] },
    execute() {
      output.push('执行');
    },
  };
  commands.register(demo);
  assert.throws(() => commands.register(demo), /重复/);
  assert.throws(() => commands.register({ ...demo, name: 'other', aliases: ['搜记忆'] }), /重复/);
  assert.equal(commands.has('other'), false);
  assert.equal(await commands.dispatch('/help'), 'handled');
  assert.match(output[0], /\/demo.*测试命令/);
  assert.deepEqual(
    (await commands.complete('demo', 'of')).map((i) => i.value),
    ['off'],
  );
  assert.equal(await commands.dispatch('/示例 on'), 'handled');
  assert.equal(output.at(-1), '执行');
});

test('无斜杠写法逐条匹配，关键词保留大小写和内部空格，路径与未知命令分开处理', async (t) => {
  const memoryStore = new MemoryStore();
  const search = t.mock.method(memoryStore, 'search', () => []);
  const tracker = new UsageTracker();
  const commands = createCommands({ tracker, memoryStore, showContext() {}, log() {} });
  for (const input of ['MEMORY Search Vue  TS', '/搜记忆 Vue  TS', '搜记忆 Vue  TS']) {
    assert.equal(await commands.dispatch(input), 'handled');
    assert.equal(search.mock.calls.at(-1)!.arguments[0], 'Vue  TS');
  }
  assert.equal(await commands.dispatch('CACHE OFF'), 'handled');
  assert.equal(tracker.cacheEnabled, false);
  for (const input of [
    '请查看 /tmp',
    '/Users/vae/project 看一下',
    'memory 是什么',
    'DREAM',
    'help',
  ]) {
    assert.equal(await commands.dispatch(input), 'chat', input);
  }
  for (const input of ['/tmp', '/skil', '/memory search', '/cache maybe', '/exit now']) {
    assert.equal(await commands.dispatch(input), 'handled', input);
  }
  assert.equal(await commands.dispatch('exit'), 'exit');
  assert.equal(await commands.dispatch('/exit'), 'exit');
});

// 使用真实的应用、队列和会话存储，只把模型响应换为本地数据，不启动外部通道。
test('本地命令不写会话，普通聊天、整理记忆和技能各发起一轮，失败不转发给模型', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agent-commands-'));
  const cwd = process.cwd();
  const env = process.env;
  t.after(() => {
    process.chdir(cwd);
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });
  process.chdir(root);
  process.env = {
    OPEN_AI_MODEL: 'offline',
    OPEN_AI_API_KEY: 'offline',
    EMBEDDING_PROVIDER: 'local',
  };
  mkdirSync('.skills/review', { recursive: true });
  writeFileSync('.skills/review/SKILL.md', '只审查改动。');
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)).messages.at(-1).content);
    const chunk = {
      choices: [{ index: 0, delta: { content: '收到' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const output: string[] = [];
  const app = createApplication(false, (message) => output.push(message));
  try {
    for (const input of [
      '/help',
      '/debug',
      '/skill load',
      '/skill load review',
      '/plugin load',
      '/plugin load a b',
      '/channel stats',
      '/cache maybe',
      '/skil',
      '/ingest missing.txt',
    ]) {
      assert.equal(await app.submit(input, {}), 'handled', input);
    }
    assert.match(output.join('\n'), /用法 \/skill load <名称>/);
    assert.match(output.join('\n'), /未知命令 \/skil/);
    assert.equal(await app.submit('/exit', {}), 'exit');
    assert.deepEqual(new SessionStore().load(), []);
    assert.deepEqual(requests, []);

    assert.equal(await app.submit('普通问题', {}), 'chat');
    assert.equal(await app.submit('dream', {}), 'handled');
    assert.equal(await app.submit('/review "a b"\n继续', {}), 'handled');
    assert.equal(requests.length, 3);
    assert.equal(requests[0], '普通问题');
    assert.match(requests[1], /memory lint/);
    assert.equal(requests[2], '只审查改动。\n\n用户指令："a b"\n继续');
    assert.equal(new SessionStore().load().filter((m) => m.role === 'user').length, 3);
  } finally {
    await app.close();
  }
});
