import { homedir } from 'node:os';
import {
  Editor,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
  type TuiMainScreen,
} from '@earendil-works/pi-tui';
import type { Application } from '../application';
import { bold, gold, singleLine, Theme } from './theme';

type Status = ReturnType<Application['status']>;

export function welcome(
  width: number,
  theme: Theme,
  model: string,
  history: number,
  cwd = process.cwd(),
) {
  const { dim, accent } = theme;
  const home = homedir();
  const dir = singleLine(cwd.startsWith(home + '/') ? '~' + cwd.slice(home.length) : cwd);
  const name = singleLine(model);
  const title = bold('>_ Mini Agent');
  if (history)
    return ['', truncateToWidth(`  ${title}  ${dim('已恢复 ' + history + ' 条消息')}`, width)];
  const gap = theme.tinted ? [] : [''];
  if (width < 30)
    return [
      '',
      truncateToWidth(' ' + title, width),
      truncateToWidth(' ' + dim(name), width),
      ...gap,
    ];

  const inner = Math.min(
    width - 6,
    Math.max(40, 12 + visibleWidth(name), 12 + visibleWidth(dir)),
    72,
  );
  // 省略路径前半段，窄屏仍能看到最末尾的项目名。
  const available = inner - 12;
  const pathWidth = visibleWidth(dir);
  const location =
    pathWidth <= available
      ? dir
      : '…' + sliceByColumn(dir, pathWidth - available + 1, available - 1, true);
  const edge = dim('│');
  const row = (text: string) =>
    '  ' + edge + '  ' + truncateToWidth(text, inner - 4, '…', true) + '  ' + edge;
  const rule = '─'.repeat(inner);
  const hint = `  输入 ${accent('/')} 选择命令，输入 ${accent('@')} 引用文件`;
  return [
    '',
    '  ' + dim('╭' + rule + '╮'),
    row(title),
    row(''),
    row(dim('模型') + '    ' + name),
    row(dim('目录') + '    ' + location),
    '  ' + dim('╰' + rule + '╯'),
    '',
    width >= visibleWidth(hint) ? hint : dim('  / 命令    @ 文件'),
    ...gap,
  ];
}

export function footer(
  width: number,
  theme: Theme,
  status: Status,
  active: boolean,
  menu: boolean,
) {
  const { dim } = theme;
  if (menu) {
    const help = width >= 40 ? '↑↓ 选择    Tab 补全    Esc 关闭' : 'Tab 补全  Esc 关闭';
    return dim(truncateToWidth('  ' + help, width));
  }
  const percent = Math.round((status.usedTokens / status.windowTokens) * 100);
  const context = (percent >= 75 ? gold : dim)(`上下文已用 ${percent}%`);
  const model = dim(singleLine(status.model) + '  ·  ');
  const hint = active ? (width >= 62 ? 'Ctrl+O 详情   Esc 取消' : 'Esc 取消') : '/help 帮助';
  const space = width - visibleWidth(hint) - 4;
  if (space < visibleWidth(context) + 2) return dim(truncateToWidth('  ' + hint, width));
  const left = visibleWidth(model + context) + 2 <= space ? model + context : context;
  return '  ' + left + ' '.repeat(space - visibleWidth(left)) + dim(hint);
}

export class CommandEditor extends Editor {
  readonly confirmCommands = new Set<string>();
  private bottom = '';
  showHint = true;

  constructor(
    ui: TuiMainScreen,
    private readonly colors: Theme,
  ) {
    super(ui, colors.editor, { paddingX: 4, autocompleteMaxVisible: 7 });
  }

  protected override renderTopBorder(width: number, hidden: number) {
    return this.colors.tinted && !hidden
      ? this.colors.panelEdge(width, '▄')
      : super.renderTopBorder(width, hidden);
  }

  protected override renderBottomBorder(width: number, hidden: number) {
    this.bottom =
      this.colors.tinted && !hidden
        ? this.colors.panelEdge(width, '▀')
        : super.renderBottomBorder(width, hidden);
    return this.bottom;
  }

  override render(width: number) {
    // 让 Pi 处理换行、滚动、光标和输入法定位。下边线之后是补全列表，单独保留。
    const lines = super.render(width);
    if (width < 10) return lines;
    const end = lines.indexOf(this.bottom, 1);
    lines[1] = '  › ' + lines[1].slice(4);
    if (this.showHint && !this.getText() && width >= 20) {
      const hint = '你想做什么？';
      lines[1] = lines[1].trimEnd() + this.colors.dim(hint);
      lines[1] += ' '.repeat(Math.max(0, width - visibleWidth(lines[1])));
    }
    if (this.colors.tinted) {
      for (let i = 1; i < end; i++) lines[i] = this.colors.panel(lines[i]);
    }
    return lines;
  }

  protected override confirmAutocomplete() {
    const before = this.getText().trim();
    const result = super.confirmAutocomplete();
    // /dream 可能删除记忆。只输入了缩写时，第一次回车仅补全。
    const after = this.getText().trim();
    if (result === 'submit' && before !== after && this.confirmCommands.has(after))
      return 'applied';
    return result;
  }
}
