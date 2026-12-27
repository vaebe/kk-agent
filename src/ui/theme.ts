import {
  stripTerminalSequences,
  type EditorTheme,
  type MarkdownTheme,
} from '@earendil-works/pi-tui';

// 模型、文件和通道传来的文本不能控制终端光标。只保留换行和制表符。
export function clean(text: string) {
  return stripTerminalSequences(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

function style(code: string) {
  return (text: string) => (process.env.NO_COLOR ? text : `\x1b[${code}m${text}\x1b[0m`);
}

export const accent = style('1;36');
export const dim = style('90');
export const green = style('32');
export const red = style('31');
export const gold = style('33');
export const bold = style('1');

export const editorTheme: EditorTheme = {
  borderColor: dim,
  selectList: {
    selectedPrefix: accent,
    selectedText: bold,
    description: dim,
    scrollInfo: dim,
    noMatch: dim,
  },
};

export const markdownTheme: MarkdownTheme = {
  heading: accent,
  link: style('4;36'),
  linkUrl: dim,
  code: gold,
  codeBlock: green,
  codeBlockBorder: dim,
  quote: dim,
  quoteBorder: dim,
  hr: dim,
  listBullet: accent,
  bold,
  italic: style('3'),
  strikethrough: style('9'),
  underline: style('4'),
};
