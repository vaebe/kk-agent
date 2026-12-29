import {
  matchesKey,
  ProcessTerminal,
  TuiMainScreen,
  truncateToWidth,
  type Terminal,
} from '@earendil-works/pi-tui';
import type { Application } from '../application';
import { consoleLog, errorText, type Log } from '../log';
import { completions } from './completion';
import { CommandEditor, footer, welcome } from './layout';
import { clean, Theme } from './theme';
import { Transcript } from './transcript';

export function createTui(terminal: Terminal = new ProcessTerminal()) {
  const ui = new TuiMainScreen(terminal);
  const colors = new Theme();
  const transcript = new Transcript(colors);
  const editor = new CommandEditor(ui, colors);
  let onNotice: (() => void) | undefined;
  let stopped = false;

  const log: Log = (message, error, kind) => {
    // 飞书可能在首屏绘制后才连上。连接成功只在 /channel status 查看。
    if (error === undefined && (kind === 'lifecycle' || (kind === 'plugin' && !onNotice))) return;
    if (stopped) return consoleLog(message, error);
    const text = error === undefined ? message : message + ' ' + errorText(error);
    transcript.notice(text, error !== undefined);
    onNotice?.();
  };

  async function run(app: Application) {
    let status = app.status();
    let active: AbortController | undefined;
    let label = '';
    let started = 0;
    let showProgress = false;
    editor.showHint = !app.history.length;

    ui.addChild({
      render: (width) => welcome(width, colors, status.model, app.history.length),
      invalidate() {},
    });
    ui.addChild(transcript);
    ui.addChild({
      render(width) {
        if (!showProgress || !active) return [];
        const message = active.signal.aborted ? '正在取消' : (transcript.activity ?? label);
        if (!message) return [];
        const elapsed = Math.floor((Date.now() - started) / 1000);
        const suffix = elapsed && width >= 16 ? `…  ${elapsed}s` : '…';
        return [
          '',
          colors.dim(truncateToWidth(' • ' + message, width - suffix.length, '') + suffix),
        ];
      },
      invalidate() {},
    });
    let mcpProgress = '';
    let mcpTick: ReturnType<typeof setInterval> | undefined;
    ui.addChild({
      render(width) {
        if (!mcpProgress) return [];
        const spinner = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
        const frame = spinner[Math.floor(Date.now() / 100) % spinner.length];
        return [colors.dim(truncateToWidth(` ${frame} ${mcpProgress}`, width))];
      },
      invalidate() {},
    });
    ui.addChild(editor);
    ui.addChild({
      render: (width) => [footer(width, colors, status, !!active, editor.isShowingAutocomplete())],
      invalidate() {},
    });
    ui.setFocus(editor);
    for (const command of app.commands.list()) {
      if (command.confirmCompletion) editor.confirmCommands.add('/' + command.name);
    }
    editor.setAutocompleteProvider(completions(app.commands));

    // 恢复历史时只展示最近的文字，不把内部推理和工具 JSON 塞回聊天区。
    for (const message of app.history.slice(-20)) {
      if (message.role !== 'assistant' && message.role !== 'user') continue;
      const text =
        typeof message.content === 'string'
          ? message.content
          : message.content
              .filter((part) => part.type === 'text')
              .map((part) => part.text)
              .join('');
      if (!text.trim()) continue;
      if (message.role === 'user') {
        editor.addToHistory(clean(text));
        transcript.user(text);
      } else {
        transcript.event({ type: 'text', text });
        transcript.finish();
      }
    }

    let exit!: () => void;
    let fail!: (error: unknown) => void;
    const done = new Promise<void>((resolve, reject) => {
      exit = resolve;
      fail = reject;
    });

    async function submit(value: string) {
      const input = value.trim();
      if (!input || active) return;
      editor.addToHistory(input);
      transcript.user(input);
      active = new AbortController();
      editor.disableSubmit = true;
      editor.showHint = false;
      // 本地命令通常立即完成，延迟显示进度，避免输入框先跳下去又跳回来。
      label = '处理中';
      started = Date.now();
      let tick: ReturnType<typeof setInterval> | undefined;
      const timer = setTimeout(() => {
        showProgress = true;
        ui.requestRender();
        tick = setInterval(() => ui.requestRender(), 1000);
      }, 120);
      try {
        const result = await app.submit(input, {
          signal: active.signal,
          emit(event) {
            transcript.event(event);
            if (event.type === 'step' || event.type === 'tool-end') label = '思考中';
            if (event.type === 'text') label = '';
            if (event.type === 'retry')
              label = `将在 ${event.delay}ms 后重试 · 第 ${event.attempt} 次`;
            if (event.type === 'usage') status = app.status();
            ui.requestRender();
          },
        });
        if (result === 'exit') exit();
      } catch (error) {
        if (active.signal.aborted) transcript.notice('已取消本轮 · 已执行的操作不会回滚');
        else log('执行失败', error);
      } finally {
        transcript.finish();
        clearTimeout(timer);
        clearInterval(tick);
        showProgress = false;
        active = undefined;
        editor.disableSubmit = false;
        status = app.status();
        ui.requestRender();
      }
    }

    editor.onSubmit = (value) => {
      void submit(value).catch(fail);
    };
    ui.addInputListener((data) => {
      if (matchesKey(data, 'ctrl+o')) transcript.toggleTools();
      else if (matchesKey(data, 'ctrl+l') && !active) transcript.clear();
      else if (matchesKey(data, 'ctrl+c')) {
        if (active) active.abort();
        else if (editor.getText()) editor.setText('');
        else exit();
      } else if (matchesKey(data, 'escape') && active && !editor.isShowingAutocomplete()) {
        active.abort();
      } else if (matchesKey(data, 'ctrl+d') && !active && !editor.getText()) {
        exit();
      } else return;
      ui.requestRender();
      return { consume: true };
    });

    let stopTheme: (() => void) | undefined;
    try {
      ui.start();
      stopTheme = colors.follow(ui);
      onNotice = () => {
        // 飞书可能在终端空闲时完成一轮对话，费用和连接状态也要随之更新。
        if (!active) status = app.status();
        ui.requestRender();
      };
      app.startMcp((completed, total) => {
        if (stopped) return;
        if (completed < total) {
          mcpProgress = `正在初始化 MCP（${completed}/${total}）`;
          mcpTick ??= setInterval(() => ui.requestRender(), 100);
        } else {
          mcpProgress = '';
          clearInterval(mcpTick);
        }
        ui.requestRender();
      });
      await done;
    } finally {
      clearInterval(mcpTick);
      onNotice = undefined;
      stopTheme?.();
      ui.stop();
      stopped = true;
    }
  }

  return { log, run };
}
