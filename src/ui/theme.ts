import {
  backgroundAnsi,
  foregroundAnsi,
  getTerminalColorMode,
  mixColors,
  parseColor,
  rgbColor,
  stripTerminalSequences,
  type EditorTheme,
  type MarkdownTheme,
  type TerminalColorScheme,
  type TerminalColors,
  type TuiMainScreen,
} from '@earendil-works/pi-tui';

// 模型、文件和通道传来的文本不能控制终端光标。只保留换行和制表符。
export function clean(text: string) {
  return stripTerminalSequences(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

export function singleLine(text: string) {
  return clean(text).replace(/[\r\n\t]/g, ' ');
}

function style(code: string, end = '0') {
  return (text: string) => (process.env.NO_COLOR ? text : `\x1b[${code}m${text}\x1b[${end}m`);
}

export const red = style('31', '39');
export const gold = style('33', '39');
export const bold = style('1', '22');

// 每个终端有自己的配色。没有收到背景色时，保持默认底色和可见的边线。
export class Theme {
  private background = '';
  private edge = '';
  private muted = '\x1b[2m';
  private highlight = '\x1b[36m';

  get tinted() {
    return Boolean(this.background && !process.env.NO_COLOR);
  }

  panel = (line: string) => (this.tinted ? this.background + line + '\x1b[49m' : line);
  // 半块字符的前景色与输入区底色一致，文字上下各留半行内边距。
  panelEdge(width: number, block: '▄' | '▀') {
    return this.edge + block.repeat(width) + '\x1b[39m';
  }

  dim = (text: string) => (process.env.NO_COLOR ? text : this.muted + text + '\x1b[22;39m');
  accent = (text: string) => (process.env.NO_COLOR ? text : this.highlight + text + '\x1b[39m');

  readonly editor: EditorTheme = {
    borderColor: this.dim,
    selectList: {
      selectedPrefix: this.accent,
      selectedText: bold,
      description: this.dim,
      scrollInfo: this.dim,
      noMatch: this.dim,
    },
  };

  readonly markdown: MarkdownTheme = {
    heading: bold,
    link: this.accent,
    linkUrl: this.dim,
    code: this.accent,
    codeBlock: (text) => text,
    codeBlockBorder: this.dim,
    quote: this.dim,
    quoteBorder: this.dim,
    hr: this.dim,
    listBullet: this.accent,
    bold,
    italic: style('3'),
    strikethrough: style('9'),
    underline: style('4'),
  };

  setColors({ background }: TerminalColors) {
    if (!background) return;
    const { r, g, b } = background;
    const dark = 0.299 * r + 0.587 * g + 0.114 * b < 128;
    const mode = getTerminalColorMode();
    const tint = mixColors(
      rgbColor(r, g, b),
      parseColor(dark ? '#ffffff' : '#000000'),
      dark ? 0.08 : 0.06,
      'srgb',
    );
    this.background = backgroundAnsi(tint, mode);
    this.edge = foregroundAnsi(tint, mode);
    this.muted = foregroundAnsi(parseColor(dark ? '#acb0ba' : '#626771'), mode);
    this.highlight = foregroundAnsi(parseColor(dark ? '#a7c8ff' : '#275fa9'), mode);
  }

  follow(ui: TuiMainScreen) {
    if (process.env.NO_COLOR) return () => {};
    let generation = 0;
    const query = (scheme?: TerminalColorScheme) => {
      const current = ++generation;
      const apply = (colors: TerminalColors) => {
        if (current !== generation || !colors.background) return;
        this.setColors(colors);
        ui.invalidate();
        ui.requestRender();
      };
      // 仅支持明暗通知的终端也能更新。迟到的旧查询不能覆盖新主题。
      if (scheme) {
        const c = scheme === 'dark' ? 24 : 255;
        apply({ background: { r: c, g: c, b: c } });
      }
      void ui.queryTerminalColors({ timeoutMs: 150, onLateReply: apply }).then(apply);
    };
    const unsubscribe = ui.onTerminalColorSchemeChange(query);
    ui.setTerminalColorSchemeNotifications(true);
    query();
    return () => {
      generation++;
      unsubscribe();
      ui.setTerminalColorSchemeNotifications(false);
    };
  }
}
