import { memoryTypes, type MemoryEntry, type MemoryStore } from '../memory/store';
import type { SearchHit } from '../memory/search';
import type { ValidationReport } from '../memory/validator';
import type { ToolDefinition } from './registry';

// 显示名称方便人看，保留文件名方便模型接着调用 read 或 delete。
function summary(entry: MemoryEntry) {
  return `[${entry.type}] ${entry.name} — ${entry.description} (${entry.filename})`;
}

export function formatMemories(entries: MemoryEntry[], reports?: ValidationReport[]) {
  const warnings = new Set(reports?.map((r) => r.entry.filename));
  const title = `共 ${entries.length} 条记忆` + (reports ? `，${warnings.size} 条有警告` : '');
  const lines = entries.map((e) => (warnings.has(e.filename) ? '⚠️ ' : '') + summary(e));
  return [title, ...lines].join('\n');
}

export function formatSearch(hits: SearchHit[]) {
  if (!hits.length) return '没有找到相关记忆。';
  const lines = hits.map((hit) => `[score=${hit.score.toFixed(2)}] ${summary(hit.entry)}`);
  return [`[BM25 搜索] 显示最相关的 ${hits.length} 条结果`, ...lines].join('\n');
}

// 终端只列问题。模型还需要看一小段正文，才能判断这条记忆该怎么处理。
export function formatLint(reports: ValidationReport[], withPreview = false) {
  if (!reports.length) return '[lint] 记忆库健康，没有发现问题。';
  const lines = [`[lint] 记忆库 ${reports.length} 条有警告`];
  for (const { entry, issues } of reports) {
    lines.push(summary(entry));
    if (withPreview) {
      const preview = entry.content.slice(0, 100).replace(/\s+/g, ' ');
      lines.push('  内容预览：' + preview + (entry.content.length > 100 ? '…' : ''));
    }
    for (const issue of issues) lines.push(`  • ${issue.kind}：${issue.message}`);
  }
  return lines.join('\n');
}

// Partial 把保存记忆需要的字段变成可选项，因为不同操作需要的参数不同。
// 例如 list 只需要 action，read 还需要 filename，save 则需要名称、类型和正文。
interface MemoryArgs extends Partial<MemoryEntry> {
  action: string;
  query?: string;
}

// 注册时先把 store 传进来，之后模型只需给出操作和参数。真正读写文件的是本地的 store。
export function createMemoryTool(store: MemoryStore): ToolDefinition {
  return {
    name: 'memory',
    description:
      '管理跨会话记忆。save 保存或更新同类型同名记忆，list 列出记忆，search 按相关度搜索，read 读取正文，delete 删除指定记忆，lint 检查全库并返回问题和内容预览。',
    // 这份参数说明会发给模型，告诉它怎么调用工具。每种操作特有的必填项在 execute 里检查。
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'list', 'search', 'read', 'delete', 'lint'] },
        name: { type: 'string', description: 'save 时必填，简短名称' },
        type: {
          type: 'string',
          enum: memoryTypes,
          description: 'user 用户偏好，feedback 纠正反馈，project 项目背景，reference 外部参考',
        },
        description: { type: 'string', description: 'save 时提供一句话摘要，每轮都会发送给模型' },
        content: { type: 'string', description: 'save 时必填，记忆正文' },
        query: { type: 'string', description: 'search 时必填，多个关键词用空格分隔' },
        filename: { type: 'string', description: 'read 和 delete 使用索引里的文件名' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    // 保存和删除都会重建同一份 MEMORY.md，所以让工具注册表串行执行，避免同时改索引。
    isConcurrencySafe: false,
    isReadOnly: false,
    maxResultChars: 4000,
    async execute(args: MemoryArgs) {
      const { action, name, type, content, description, query, filename } = args;
      switch (action) {
        case 'save': {
          if (!name || !type || !content) throw new Error('保存记忆需要 name、type 和 content');
          // 例如 type 为 user、name 为“讲解偏好”时，保存后返回 user_讲解偏好.md。
          const saved = store.save({ name, type, content, description: description ?? name });
          return '已保存记忆 ' + saved;
        }
        case 'list':
          return formatMemories(store.list());
        case 'search':
          if (!query?.trim()) throw new Error('请输入搜索关键词');
          return formatSearch(store.search(query));
        case 'lint':
          return formatLint(store.lint(), true);
        // read 和 delete 都需要文件名，所以共用下面的参数检查。read 返回后就不会执行删除。
        case 'read':
        case 'delete':
          if (!filename) throw new Error('请提供记忆文件名');
          if (action === 'read') return store.loadFile(filename) ?? '文件不存在: ' + filename;
          return store.delete(filename) ? '已删除记忆 ' + filename : '文件不存在: ' + filename;
        default:
          throw new Error('未知的记忆操作');
      }
    },
  };
}
