import { Container, Markdown, Text, truncateToWidth } from '@earendil-works/pi-tui';
import type { AgentEvent } from '../agent/events';
import { accent, bold, clean, dim, gold, green, markdownTheme, red } from './theme';

function display(value: unknown) {
  return clean(typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? ''));
}

class ToolRow extends Text {
  private result?: string;
  private failed = false;
  private expanded = false;

  constructor(
    private name: string,
    private input: string,
  ) {
    super('', 2, 0);
    this.update();
  }

  finish(output: unknown, failed: boolean) {
    this.result = display(output);
    this.failed = failed;
    this.update();
  }

  expand(value: boolean) {
    this.expanded = value;
    this.update();
  }

  private update() {
    const icon = this.result === undefined ? gold('◌') : this.failed ? red('×') : green('✓');
    const compact = (text: string) => truncateToWidth(text.replace(/\s+/g, ' '), 68);
    const args = this.expanded ? '\n' + this.input : ' ' + dim(compact(this.input));
    let text = `${icon} ${bold(this.name)}${args}`;
    if (this.result !== undefined) {
      const output = this.expanded ? this.result : compact(this.result);
      text += '\n  └ ' + (this.failed ? red : dim)(output || '无输出');
    }
    this.setText(text);
  }
}

// 输入框独立于对话记录。收到一个文本片段时只更新当前回答，不重建整个页面。
export class Transcript extends Container {
  private tools: ToolRow[] = [];
  private pending = new Map<string, ToolRow>();
  private expanded = false;
  private reply?: Markdown;
  private buffer = '';

  user(input: string) {
    this.addChild(new Text('\n' + accent('❯ ') + bold(clean(input)), 1, 0));
  }

  notice(text: string, error = false) {
    this.addChild(new Text((error ? red : dim)(clean(text)), 1, 0));
  }

  event(event: AgentEvent) {
    switch (event.type) {
      case 'text':
        if (!this.reply) {
          this.buffer = '';
          this.reply = new Markdown('', 2, 0, markdownTheme);
          this.addChild(this.reply);
        }
        this.buffer += event.text;
        this.reply.setText(clean(this.buffer));
        break;
      case 'tool-start': {
        this.reply = undefined;
        const row = new ToolRow(clean(event.name), display(event.input));
        row.expand(this.expanded);
        this.tools.push(row);
        this.pending.set(event.id, row);
        this.addChild(row);
        break;
      }
      case 'tool-end':
        this.pending.get(event.id)?.finish(event.output, event.failed);
        this.pending.delete(event.id);
        break;
      case 'notice':
        this.notice(event.text);
        break;
      case 'retry':
        // 失败的半截回答没有存档，重新请求时从空白开始显示。
        if (this.reply) this.removeChild(this.reply);
        this.reply = undefined;
        break;
      case 'step':
        this.reply = undefined;
        break;
    }
  }

  finish() {
    for (const row of this.pending.values()) row.finish('已中断，结果未知', true);
    this.pending.clear();
    this.reply = undefined;
    this.buffer = '';
  }

  toggleTools() {
    this.expanded = !this.expanded;
    for (const tool of this.tools) tool.expand(this.expanded);
  }

  clear() {
    this.finish();
    this.tools = [];
    super.clear();
  }
}
