import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  stripTerminalSequences,
  visibleWidth,
  TuiMainScreen,
  type Terminal,
} from '@earendil-works/pi-tui';
import type { Application } from '../src/application';
import { createCommands } from '../src/commands';
import { MemoryStore } from '../src/memory/store';
import { SkillLoader } from '../src/skills/loader';
import { UsageTracker } from '../src/usage/tracker';
import { completions } from '../src/ui/completion';
import { welcome, footer, CommandEditor } from '../src/ui/layout';
import { Theme } from '../src/ui/theme';
import { Transcript } from '../src/ui/transcript';
import { createTui } from '../src/ui/tui';

test('命令和首行结果间空一行，同一条命令的多行输出保持紧凑', () => {
  const transcript = new Transcript();
  transcript.user('/channel');
  transcript.notice('[channels] feishu');
  transcript.finish();
  transcript.user('/plugin');
  transcript.notice('[已加载] supabase');
  transcript.notice('  工具：query');
  transcript.finish();
  transcript.user('/cache maybe');
  transcript.notice('用法 /cache <on | off>', true);
  for (const width of [40, 80, 120]) {
    const lines = transcript.render(width).map((line) => stripTerminalSequences(line).trim());
    assert.deepEqual(lines, [
      '',
      '› /channel',
      '',
      '[channels] feishu',
      '',
      '› /plugin',
      '',
      '[已加载] supabase',
      '工具：query',
      '',
      '› /cache maybe',
      '',
      '用法 /cache <on | off>',
    ]);
  }
});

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
function testTerminal() {
  let output = '';
  let resize!: () => void;
  let key!: (data: string) => void;
  let stopped = false;
  const terminal: Terminal = {
    columns: 80,
    rows: 24,
    kittyProtocolActive: false,
    start(input, onResize) {
      key = input;
      resize = onResize;
    },
    stop() {
      stopped = true;
    },
    async drainInput() {},
    write(text) {
      output += text;
    },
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
  return {
    terminal,
    key: (value: string) => key(value),
    output: () => output,
    stopped: () => stopped,
    resize: (width: number) => {
      Object.assign(terminal, { columns: width });
      resize();
    },
  };
}

function runTui(
  submit: Application['submit'],
  history: Application['history'] = [],
  startup = false,
  startMcp: Application['startMcp'] = () => {},
) {
  const screen = testTerminal();
  const ui = createTui(screen.terminal);
  if (startup) {
    ui.log('常规启动日志', undefined, 'plugin');
    ui.log('通道启动失败', new Error('离线测试'));
  }

  const app: Application = {
    commands: testCommands(),
    history,
    start: async () => {},
    startMcp,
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
  return { ui, done, ...screen };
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

test('新会话只展示欢迎卡片和必要的异常，恢复会话直接显示记录', async (t) => {
  const first = runTui(async () => 'chat', [], true);
  await t.waitFor(() => assert.match(first.output(), /你想做什么/));
  first.ui.log('[feishu] 长连接已建立', undefined, 'lifecycle');
  first.ui.log('[feishu] 连接异常', new Error('断线'));
  await t.waitFor(() => assert.match(first.output(), /断线/));
  const opening = stripTerminalSequences(first.output());
  first.key('\x03');
  await first.done;
  assert.match(opening, />_ Mini Agent.*模型.*目录.*你想做什么？/s);
  assert.match(opening, /通道启动失败 离线测试/);
  assert.doesNotMatch(opening, /常规启动日志|长连接已建立|未配置单价|活跃工具|飞书未配置/);

  const resumed = runTui(
    async () => 'chat',
    [
      { role: 'user', content: '以前的问题' },
      { role: 'assistant', content: '以前的回答' },
    ],
  );
  await t.waitFor(() => assert.match(resumed.output(), /以前的回答/));
  const previous = stripTerminalSequences(resumed.output());
  resumed.key('\x03');
  await resumed.done;
  assert.match(previous, /已恢复 2 条消息.*› 以前的问题.*• 以前的回答/s);
  assert.doesNotMatch(previous, /你想做什么|╭/);
});

test('并发读搜按发起顺序合并，写入、执行、失败与中断独立显示，详情保留原始结果', () => {
  const transcript = new Transcript();
  const files = ['甲.ts', '乙.ts', '丙.ts', '丁.ts'];
  const start = (id: string, name: string, input: unknown) =>
    transcript.event({ type: 'tool-start', id, name, input });
  const finish = (id: string, output: string, failed = false) =>
    transcript.event({ type: 'tool-end', id, output, failed });
  start('a', 'read_file', { path: files[0] });
  start('b', 'grep', { pattern: '测试' });
  start('c', 'read_file', { path: files[1] });
  start('d', 'read_file', { path: files[2] });
  start('e', 'read_file', { path: files[3] });
  assert.match(transcript.activity!, /5 项操作/);
  finish('e', '文件正文丁');
  finish('d', '文件不存在', true);
  finish('c', '文件正文乙');
  finish('b', '命中位置');
  assert.match(transcript.activity!, /正在读取 甲.ts/);
  finish('a', '文件正文甲');
  start('f', 'edit_file', { path: '丁.ts', new_string: '仅在详情展示的内容' });
  finish('f', '已替换');
  start('g', 'bash', { command: 'pnpm exec tsc --noEmit' });
  finish('g', '通过');
  start('h', 'read_file', { path: '戊.ts' });
  transcript.finish();
  assert.equal(transcript.activity, undefined);
  const render = () => stripTerminalSequences(transcript.render(80).join('\n'));
  assert.match(
    render(),
    /已读取 2 个文件，搜索 1 次.*甲.ts、乙.ts.*读取失败.*丙.ts.*文件不存在.*已读取 1 个文件.*丁.ts.*已修改.*丁.ts.*已执行.*pnpm exec tsc --noEmit.*已中断/s,
  );
  assert.doesNotMatch(render(), /文件正文|仅在详情展示|命中位置|正在/);
  transcript.toggleTools();
  assert.match(render(), /甲.ts.*文件正文甲.*命中位置.*乙.ts.*文件正文乙.*仅在详情展示/s);
  transcript.toggleTools();
  assert.match(render(), /已读取 2 个文件/);
});

test('40、80、120 列下按宽度选择提示，窄屏仍能看见项目名、上下文和取消键', () => {
  const theme = new Theme();
  const status = {
    model: 'offline-model-with-long-name',
    usedTokens: 85,
    windowTokens: 100,
    cost: 0,
    tools: 10,
    skills: 1,
    feishu: '未配置',
  };
  for (const width of [40, 80, 120]) {
    const lines = welcome(width, theme, status.model, 0, '/tmp/projects/测试目录/mini-agent');
    assert.match(stripTerminalSequences(lines.join('\n')), /mini-agent/);
    const working = footer(width, theme, status, true, false);
    assert.match(stripTerminalSequences(working), /上下文已用 85%.*Esc 取消/);
    const menu = footer(width, theme, status, true, true);
    assert.match(stripTerminalSequences(menu), /Tab 补全.*Esc 关闭/);
    assert.ok([...lines, working, menu].every((line) => visibleWidth(line) <= width));
  }
});

test('输入区上下各有半行底色和半行留白，换行和补全保持对齐', async (t) => {
  const before = process.env.NO_COLOR;
  t.after(() => {
    if (before === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = before;
  });
  delete process.env.NO_COLOR;

  const theme = new Theme();
  const ui = new TuiMainScreen(testTerminal().terminal);
  const editor = new CommandEditor(ui, theme);
  ui.setFocus(editor);
  assert.match(editor.render(40)[0], /─/);
  theme.setColors({ background: { r: 24, g: 25, b: 29 } });
  const dark = editor.render(40);
  const tint = (line: string) => line.match(/\x1b\[48;[0-9;]+m/)?.[0];
  assert.equal(dark.length, 3);
  assert.equal(stripTerminalSequences(dark[0]), '▄'.repeat(40));
  assert.ok(tint(dark[1]));
  assert.equal(stripTerminalSequences(dark[2]), '▀'.repeat(40));
  assert.ok(dark[0].startsWith(tint(dark[1])!.replace('[48;', '[38;')));
  assert.ok(welcome(40, theme, 'offline', 0).at(-1)?.trim());
  assert.match(stripTerminalSequences(dark[1]), /› .*你想做什么/);
  assert.equal(editor.getText(), '');
  const draft = '中文输入测试'.repeat(12) + '\n第二行';
  editor.setText(draft);
  const cursor = editor.getCursor();
  theme.setColors({ background: { r: 255, g: 255, b: 255 } });
  assert.notEqual(tint(editor.render(40)[1]), tint(dark[1]));
  for (const width of [40, 80, 120, 40]) {
    const lines = editor.render(width);
    assert.equal(stripTerminalSequences(lines[0]), '▄'.repeat(width));
    assert.equal(stripTerminalSequences(lines.at(-1)!), '▀'.repeat(width));
    assert.ok(lines.slice(1, -1).every(tint));
    assert.ok(lines.every((line) => visibleWidth(line) === width));
    assert.doesNotMatch(lines.join(''), /你想做什么/);
  }
  assert.deepEqual(editor.getCursor(), cursor);
  assert.equal(editor.getText(), draft);
  editor.setText('');
  editor.setAutocompleteProvider(completions(testCommands()));
  editor.handleInput('/');
  await t.waitFor(() => assert.ok(editor.isShowingAutocomplete()));
  const menu = editor.render(80);
  assert.equal(stripTerminalSequences(menu[2]), '▀'.repeat(80));
  assert.ok(menu.length > 3);
  assert.equal(menu.filter(tint).length, 1);
  editor.handleInput('\x1b');
  process.env.NO_COLOR = '1';
  assert.match(editor.render(40)[0], /─/);
  assert.doesNotMatch(editor.render(40).join(''), /\x1b\[48;/);
});

test('终端回报颜色、切换明暗和调整窗口大小不会提交或丢掉草稿', async (t) => {
  const before = process.env.NO_COLOR;
  t.after(() => {
    if (before === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = before;
  });
  delete process.env.NO_COLOR;
  const inputs: string[] = [];
  const { key, done, output, resize } = runTui(async (input) => {
    inputs.push(input);
    return 'exit';
  });
  key('\x1b]11;rgb:1818/1919/1d1d\x07');
  key('\x1b[?1;2c');
  await t.waitFor(() => assert.match(output(), /\x1b\[48;/));
  const initial = output();
  key('甲');
  key('\n');
  key('\x1b[?997;2n');
  resize(40);
  await t.waitFor(() => assert.match(output().slice(initial.length), /\x1b\[48;/));
  key('乙');
  resize(120);
  key('\r');
  await done;
  assert.deepEqual(inputs, ['甲\n乙']);
  const tint = (text: string) => text.match(/\x1b\[48;[0-9;]+m/)?.[0];
  assert.notEqual(tint(initial), tint(output().slice(initial.length)));
  assert.match(output(), /\x1b\[\?2031l/);
});

test('MCP 初始化期间可发送消息，进度消失时保留下一条草稿', async (t) => {
  let update!: Parameters<Application['startMcp']>[0];
  const inputs: string[] = [];
  const { key, done, output, resize } = runTui(
    async (input) => {
      inputs.push(input);
      return inputs.length === 2 ? 'exit' : 'chat';
    },
    [],
    false,
    (progress) => {
      update = progress;
      progress(0, 1);
    },
  );
  t.after(() => key('\x04'));
  await t.waitFor(() => assert.match(output(), /正在初始化 MCP（0\/1）/));
  key('你好');
  key('\r');
  await setImmediate();
  assert.deepEqual(inputs, ['你好']);
  key('草稿');
  update(1, 1);
  const offset = output().length;
  resize(40);
  await t.waitFor(() => assert.match(output().slice(offset), /草稿/));
  assert.doesNotMatch(output().slice(offset), /正在初始化/);
  key('\r');
  await done;
  assert.deepEqual(inputs, ['你好', '草稿']);
});
