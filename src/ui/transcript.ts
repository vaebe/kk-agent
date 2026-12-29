import { Container, Markdown, Spacer, Text } from '@earendil-works/pi-tui';
import type { AgentEvent } from '../agent/events';
import { clean, red, Theme } from './theme';
import { ToolSummary } from './tool-summary';

class UserMessage extends Text {
  constructor(
    input: string,
    private readonly colors: Theme,
  ) {
    super(clean(input), 0, 0);
  }

  override render(width: number) {
    if (width < 6) return super.render(width);
    const lines = super.render(width - 5);
    return [
      '',
      ...lines.map((line, i) => this.colors.panel((i === 0 ? '  › ' : '    ') + line + ' ')),
    ];
  }
}

class Reply extends Markdown {
  override render(width: number) {
    const lines = super.render(Math.max(1, width - 4));
    if (!lines.length || width < 5) return lines;
    return ['', ...lines.map((line, i) => (i === 0 ? ' • ' : '   ') + line)];
  }
}

// 输入框独立于对话记录。收到一个文本片段时只更新当前回答，不重建整个页面。
export class Transcript extends Container {
  private tools: ToolSummary[] = [];
  private pending = new Map<string, ReturnType<ToolSummary['start']>>();
  private expanded = false;
  private reply?: Reply;
  private buffer = '';

  constructor(private readonly colors = new Theme()) {
    super();
  }

  get activity() {
    if (this.pending.size > 1) return `正在执行 ${this.pending.size} 项操作`;
    return this.pending.values().next().value?.label;
  }

  user(input: string) {
    this.addChild(new UserMessage(input, this.colors));
  }

  notice(text: string, error = false) {
    const message = clean(text);
    // 一条命令可能逐行输出结果，只在首行前留白。
    if (this.children.at(-1) instanceof UserMessage && !message.startsWith('\n')) {
      this.addChild(new Spacer());
    }
    this.addChild(new Text((error ? red : this.colors.dim)(message), 2, 0));
  }

  event(event: AgentEvent) {
    switch (event.type) {
      case 'text':
        if (!this.reply) {
          this.buffer = '';
          this.reply = new Reply('', 0, 0, this.colors.markdown);
          this.addChild(this.reply);
        }
        this.buffer += event.text;
        this.reply.setText(clean(this.buffer));
        break;
      case 'tool-start': {
        this.reply = undefined;
        const last = this.children.at(-1);
        const group = last instanceof ToolSummary ? last : new ToolSummary(this.colors);
        if (group !== last) {
          group.expand(this.expanded);
          this.tools.push(group);
          this.addChild(group);
        }
        this.pending.set(event.id, group.start(event.name, event.input));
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
