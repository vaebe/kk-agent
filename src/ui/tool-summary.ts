import { Text, truncateToWidth } from '@earendil-works/pi-tui';
import { clean, red, singleLine, Theme } from './theme';

function display(value: unknown) {
  return clean(typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? ''));
}

function describe(name: string, input: unknown) {
  const args = (input ?? {}) as Record<string, unknown>;
  const field = (key: string) => (typeof args[key] === 'string' ? singleLine(args[key]) : '');
  switch (name) {
    case 'read_file':
      return { verb: '读取', target: field('path'), group: 'read' };
    case 'grep':
    case 'glob':
      return { verb: '搜索', target: field('pattern'), group: 'search' };
    case 'list_directory':
      return { verb: '查看目录', target: field('path') || '.' };
    case 'write_file':
      return { verb: '写入', target: field('path') };
    case 'edit_file':
      return { verb: '修改', target: field('path') };
    case 'bash':
      return { verb: '执行', target: display(args.command) };
    case 'tool_search':
      return { verb: '查找工具', target: field('query') };
    case 'start_preview':
      return { verb: '启动预览', target: 'app/' };
    case 'get_weather':
      return { verb: '查询天气', target: field('city') };
    case 'calculator':
      return { verb: '计算', target: field('expression') };
    case 'web_search':
      return { verb: '搜索网页', target: field('query') };
    case 'fetch_url':
      return { verb: '获取网页', target: field('url') };
    case 'rag_search':
      return { verb: '搜索知识库', target: field('query') };
    case 'rag_ingest':
      return { verb: '导入', target: field('path') };
    case 'memory':
      return { verb: '操作记忆', target: field('action') };
    default:
      return { verb: '调用', target: singleLine(name), generic: true };
  }
}

interface Call {
  name: string;
  input: string;
  action: ReturnType<typeof describe>;
  output?: string;
  failed?: boolean;
}

// 按发起顺序保留每次调用。等结果返回后再合并连续成功的操作，失败项会把摘要分开。
export class ToolSummary extends Text {
  private calls: Call[] = [];
  private renderedWidth = 0;
  private expanded = false;

  constructor(private readonly colors: Theme) {
    super('', 1, 0);
  }

  start(name: string, input: unknown) {
    const action = describe(name, input);
    const call: Call = { name: singleLine(name), input: display(input), action };
    this.calls.push(call);
    this.invalidate();
    return {
      label: ('正在' + action.verb + ' ' + singleLine(action.target)).trimEnd(),
      finish: (output: unknown, failed: boolean) => {
        call.output = display(output);
        call.failed = failed;
        this.invalidate();
      },
    };
  }

  expand(expanded: boolean) {
    this.expanded = expanded;
    this.invalidate();
  }

  override invalidate() {
    this.renderedWidth = 0;
    super.invalidate();
  }

  override render(width: number) {
    if (width !== this.renderedWidth) {
      this.setText(this.format(width));
      this.renderedWidth = width;
    }
    return super.render(width);
  }

  private format(width: number) {
    const { dim } = this.colors;
    const lines: string[] = [];
    const short = (s: string) => truncateToWidth(singleLine(s), Math.max(1, width - 6), '…');
    let files: string[] = [];
    let searches: string[] = [];
    function flush() {
      if (!files.length && !searches.length) return;
      const parts = [];
      if (files.length) parts.push(`读取 ${files.length} 个文件`);
      if (searches.length) parts.push(`搜索 ${searches.length} 次`);
      lines.push(dim('• 已' + parts.join('，')));
      const targets = files.length ? files : searches;
      lines.push(dim('  └ ' + short(targets.join('、'))));
      files = [];
      searches = [];
    }

    for (const call of this.calls) {
      const { action, name, input, output, failed } = call;
      if (!this.expanded && output !== undefined && !failed && action.group) {
        (action.group === 'read' ? files : searches).push(action.target);
        continue;
      }
      flush();
      if (this.expanded) {
        lines.push(
          (failed ? red : dim)(`${failed ? '×' : output === undefined ? '◌' : '✓'} ${name}`),
        );
        lines.push(input);
        if (output !== undefined) lines.push((failed ? red : dim)(output || '无输出'));
        continue;
      }
      // 正在执行的工具由输入框上方的进度行显示。
      if (output === undefined) continue;
      const target = action.target;
      if (failed) {
        lines.push(red(`× ${action.generic ? target : action.verb + '失败  ' + target}`));
        lines.push(red('  └ ' + short(output || '执行失败')));
      } else if (action.generic) {
        lines.push(dim('✓ ' + target));
        if (output && !/^(?:\{|\[)/.test(output.trim())) lines.push(dim('  └ ' + short(output)));
      } else {
        lines.push(dim(`• 已${action.verb}  ${target}`));
        if (
          name === 'calculator' ||
          name === 'bash' ||
          name === 'get_weather' ||
          name === 'start_preview'
        ) {
          const first = output.trim().split('\n', 1)[0];
          if (first) lines.push(dim('  └ ' + short(first)));
        }
      }
    }
    flush();
    return lines.length ? '\n' + lines.join('\n') : '';
  }
}
