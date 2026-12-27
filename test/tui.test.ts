import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { stripTerminalSequences, visibleWidth, type Terminal } from '@earendil-works/pi-tui';
import type { Application } from '../src/application';
import { createCommands } from '../src/commands';
import { MemoryStore } from '../src/memory/store';
import { SkillLoader } from '../src/skills/loader';
import { UsageTracker } from '../src/usage/tracker';
import { completions } from '../src/ui/completion';
import { Transcript } from '../src/ui/transcript';
import { createTui } from '../src/ui/tui';

test('工具倒序返回时按 ID 更新，展开不影响正文，终端控制字符不能穿透', () => {
  const transcript = new Transcript();
  const long = 'a'.repeat(100) + '末尾';
  transcript.event({ type: 'tool-start', id: 'a', name: '读取甲', input: {} });
  transcript.event({ type: 'tool-start', id: 'b', name: '读取乙', input: {} });
  transcript.event({ type: 'tool-end', id: 'b', output: '失败乙', failed: true });
  transcript.event({ type: 'tool-end', id: 'a', output: '返回甲' + long, failed: false });
  transcript.event({ type: 'text', text: '你好\x1b[2J' });
  transcript.event({ type: 'text', text: '**世界**' });
  const render = () => stripTerminalSequences(transcript.render(48).join('\n'));
  assert.match(render(), /✓ 读取甲.*返回甲.*× 读取乙.*失败乙.*你好世界/s);
  assert.doesNotMatch(render(), /末尾/);
  transcript.toggleTools();
  assert.match(render(), /末尾/);
  assert.ok(
    transcript.render(32).every((line) => visibleWidth(line) <= 32 && !line.includes('\x1b[2J')),
  );
  transcript.finish();
  transcript.clear();
  assert.equal(render(), '');
});

test('重试丢弃半截回复，保留上一轮，取消后不再显示工具执行中', () => {
  const transcript = new Transcript();
  transcript.event({ type: 'text', text: '上一轮' });
  transcript.finish();
  transcript.event({ type: 'text', text: '半截' });
  transcript.event({ type: 'retry', attempt: 1, delay: 20 });
  transcript.event({ type: 'text', text: '完整' });
  transcript.event({ type: 'tool-start', id: 'x', name: 'bash', input: {} });
  transcript.finish();
  const text = stripTerminalSequences(transcript.render(80).join('\n'));
  assert.match(text, /上一轮.*完整.*已中断/s);
  assert.doesNotMatch(text, /半截|◌/);
});

function testCommands() {
  const loader = new SkillLoader();
  loader.load();
  return createCommands({
    tracker: new UsageTracker(),
    memoryStore: new MemoryStore(),
    showContext() {},
    skills: { loader, active: new Set() },
    log() {},
  });
}

test('命令菜单包含动态技能，@ 只把选中的路径插入当前输入', async () => {
  const provider = completions(testCommands());
  const options = { signal: new AbortController().signal };
  const skills = await provider.getSuggestions(['/code'], 0, 5, options);
  assert.equal(skills?.items[0].value, 'code-review');
  const line = '看一下 @src/ui/tui.ts';
  const paths = await provider.getSuggestions([line], 0, line.length, options);
  const item = paths?.items.find((item) => item.value === 'src/ui/tui.ts');
  assert.ok(paths && item);
  assert.deepEqual(provider.applyCompletion([line], 0, line.length, item, paths.prefix).lines, [
    '看一下 src/ui/tui.ts ',
  ]);
});

// 使用真正的 Pi 编辑器，把终端的读写换成内存。按键从输入监听器进入，不直接调用业务处理函数。
function runTui(submit: Application['submit']) {
  let key!: (data: string) => void;
  let stopped = false;
  const terminal: Terminal = {
    columns: 80,
    rows: 24,
    kittyProtocolActive: false,
    start(input) {
      key = input;
    },
    stop() {
      stopped = true;
    },
    async drainInput() {},
    write() {},
    moveBy() {},
    hideCursor() {},
    showCursor() {},
    clearLine() {},
    clearFromCursor() {},
    clearScreen() {},
    setTitle() {},
    setProgress() {},
    setProgramStatus() {},
  };
  const ui = createTui(terminal);
  const app: Application = {
    commands: testCommands(),
    history: [],
    start: async () => {},
    close: async () => {},
    status: () => ({
      model: 'offline',
      usedTokens: 0,
      windowTokens: 5000,
      cost: 0,
      tools: 2,
      skills: 0,
      feishu: '未配置',
    }),
    submit,
  };
  const done = ui.run(app);
  return { ui, key, done, stopped: () => stopped };
}

test('后台通知保留多行草稿，忙时不重复提交，Esc 取消后可继续，退出归还终端', async () => {
  const inputs: string[] = [];
  const { ui, key, done, stopped } = runTui(async (input, { signal }) => {
    inputs.push(input);
    if (inputs.length === 1)
      await new Promise((_, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
      });
    return 'chat';
  });
  key('甲');
  key('\n');
  ui.log('[feishu] 已连接');
  key('乙');
  key('\r');
  key('三');
  key('\r');
  key('\x1b');
  await setImmediate();
  key('\r');
  await setImmediate();
  key('\x03');
  await done;
  assert.deepEqual(inputs, ['甲\n乙', '三']);
  assert.ok(stopped());
});

test(
  '空回车忽略，Esc 关闭菜单，/dr 回车只补全，再次回车才整理，/exit 通过应用退出',
  { timeout: 3000 },
  async () => {
    const commands = testCommands();
    const inputs: string[] = [];
    const turns: string[] = [];
    const { key, done, stopped } = runTui(async (input) => {
      inputs.push(input);
      return commands.dispatch(input, async (prompt) => {
        turns.push(prompt);
      });
    });
    async function type(text: string) {
      for (const char of text) key(char);
      await setImmediate();
    }
    await type('\r');
    await type('/dr');
    await type('\x1b');
    await type('\r');
    assert.deepEqual(inputs, ['/dr']);
    await type('/dr');
    await type('\r');
    assert.deepEqual(inputs, ['/dr']);
    assert.equal(turns.length, 0);
    await type('\r');
    assert.equal(turns.length, 1);
    await type('/dream');
    await type('\r');
    assert.equal(turns.length, 2);
    await type('/exit');
    await type('\r');
    await done;
    assert.deepEqual(inputs, ['/dr', '/dream', '/dream', '/exit']);
    assert.ok(stopped());
  },
);

test('子命令、缓存开关和导入路径使用命令自己的候选', async () => {
  const commands = testCommands();
  assert.deepEqual(
    (await commands.complete('skill', '')).map((item) => item.label),
    ['list', 'load', 'unload'],
  );
  assert.deepEqual(
    (await commands.complete('cache', '')).map((item) => item.value),
    ['on', 'off'],
  );
  const files = await commands.complete('ingest', 'README');
  assert.ok(files.some((item) => item.value === 'README.md'));
});
