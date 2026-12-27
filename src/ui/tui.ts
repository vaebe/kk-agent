import { basename } from 'node:path';
import {
  Container,
  Editor,
  Loader,
  matchesKey,
  ProcessTerminal,
  Text,
  TuiMainScreen,
  truncateToWidth,
  type Terminal,
} from '@earendil-works/pi-tui';
import type { Application } from '../application';
import { consoleLog, errorText, type Log } from '../log';
import { completions } from './completion';
import { accent, bold, clean, dim, editorTheme, gold } from './theme';
import { Transcript } from './transcript';

class CommandEditor extends Editor {
  readonly confirmCommands = new Set<string>();

  protected override confirmAutocomplete() {
    const before = this.getText().trim();
    const result = super.confirmAutocomplete();
    // /dream 可能删除记忆。只输入了缩写时，第一次回车仅补全。
    const after = this.getText().trim();
    if (result === 'submit' && before !== after && this.confirmCommands.has(after)) {
      return 'applied';
    }
    return result;
  }
}

export function createTui(terminal: Terminal = new ProcessTerminal()) {
  const ui = new TuiMainScreen(terminal);
  const transcript = new Transcript();
  const progress = new Container();
  const editor = new CommandEditor(ui, editorTheme, { paddingX: 1, autocompleteMaxVisible: 7 });
  let footer = '';
  let onNotice: (() => void) | undefined;
  let stopped = false;

  const log: Log = (message, error) => {
    if (stopped) return consoleLog(message, error);
    const text = error === undefined ? message : message + ' ' + errorText(error);
    transcript.notice(text, error !== undefined);
    onNotice?.();
  };

  async function run(app: Application) {
    let status = app.status();
    const title = accent('◆ Mini Agent') + dim('  /  ') + bold(clean(basename(process.cwd())));
    const session = app.history.length ? `恢复 ${app.history.length} 条消息` : '新会话';
    const header = new Text('', 1, 1);
    ui.addChild(header);
    ui.addChild(transcript);
    ui.addChild(progress);
    ui.addChild(editor);
    ui.addChild({ render: (width) => [truncateToWidth(footer, width)], invalidate() {} });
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

    let active: AbortController | undefined;
    let loader: Loader | undefined;
    let exit!: () => void;
    let fail!: (error: unknown) => void;
    const done = new Promise<void>((resolve, reject) => {
      exit = resolve;
      fail = reject;
    });

    function refresh(next = app.status()) {
      status = next;
      const detail = `${session}  ·  ${status.tools} 个活跃工具  ·  ${status.skills} 个技能  ·  飞书${status.feishu}`;
      header.setText(title + '\n' + dim(detail));
      const percent = Math.round((status.usedTokens / status.windowTokens) * 100);
      const context = `上下文 ${percent}%`;
      const cost = status.cost === null ? '未配置单价' : `≈ $${status.cost.toFixed(5)}`;
      const hint = active ? 'Esc 取消  Ctrl+O 详情' : '/ 命令  @ 文件  Ctrl+J 换行  Ctrl+O 详情';
      footer = ` ${accent(clean(status.model))}  ${percent >= 75 ? gold(context) : context}  ${cost}  ${dim(hint)}`;
    }

    async function submit(value: string) {
      const input = value.trim();
      if (!input || active) return;
      editor.addToHistory(input);
      transcript.user(input);
      active = new AbortController();
      editor.disableSubmit = true;
      refresh(status);
      // 本地命令通常立即完成，延迟显示动画，避免输入框先跳下去又跳回来。
      let label = '处理中…';
      const timer = setTimeout(() => {
        loader = new Loader(ui, accent, dim, active?.signal.aborted ? '正在取消…' : label);
        progress.addChild(loader);
        ui.requestRender();
      }, 120);
      try {
        const result = await app.submit(input, {
          signal: active.signal,
          emit(event) {
            transcript.event(event);
            if (event.type === 'step') label = `第 ${event.step} 步 · 思考中…`;
            if (event.type === 'tool-start') label = '执行 ' + clean(event.name);
            if (event.type === 'text') label = '正在回复…';
            if (event.type === 'retry')
              label = `将在 ${event.delay}ms 后重试 · 第 ${event.attempt} 次`;
            loader?.setMessage(label);
            if (event.type === 'usage') refresh();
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
        loader?.stop();
        loader = undefined;
        progress.clear();
        active = undefined;
        editor.disableSubmit = false;
        refresh();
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
      if (active?.signal.aborted) loader?.setMessage('正在取消…');
      ui.requestRender();
      return { consume: true };
    });

    refresh(status);
    try {
      ui.start();
      onNotice = () => {
        // 飞书可能在终端空闲时完成一轮对话，费用和连接状态也要随之更新。
        if (!active) refresh();
        ui.requestRender();
      };
      await done;
    } finally {
      onNotice = undefined;
      loader?.stop();
      ui.stop();
      stopped = true;
    }
  }

  return { log, run };
}
