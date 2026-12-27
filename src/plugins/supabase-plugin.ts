import type { PluginDefinition } from './types';

// 课程用这四张示例表演示工具调用，查表、筛选都在本地完成。
const mockData: Record<string, Record<string, unknown>[]> = {
  users: [
    { id: 1, name: '张三', email: 'zhang@example.com', role: 'admin' },
    { id: 2, name: '李四', email: 'li@example.com', role: 'user' },
    { id: 3, name: '王五', email: 'wang@example.com', role: 'user' },
  ],
  posts: [
    { id: 1, title: 'Agent 开发入门', author_id: 1, status: 'published' },
    { id: 2, title: 'Plugin 架构设计', author_id: 1, status: 'draft' },
  ],
  comments: [{ id: 1, post_id: 1, user_id: 2, content: '写得不错！' }],
  sessions: [{ id: 'sess-001', user_id: 1, created_at: '2026-05-01T10:00:00Z' }],
};

export const supabasePlugin: PluginDefinition = {
  name: 'supabase',
  version: '1.0.0',
  description: 'Supabase 示例，支持列出表、查询和模拟插入',
  config: {
    supabaseUrl: '${SUPABASE_URL}',
    supabaseKey: '${SUPABASE_KEY}',
  },

  activate(api) {
    const { supabaseUrl, supabaseKey } = api.getConfig();
    // 和课程一样，配齐参数后只预览操作。工具结果会发给模型，不能把密钥放进去。
    const preview = Boolean(supabaseUrl && supabaseKey);
    api.log(preview ? '仅预览操作，未连接真实数据库' : '使用本地示例数据，未连接真实数据库');

    // 插件只写 query 这样的短名称。PluginManager 会统一加上 supabase__ 前缀。
    api.registerTools([
      {
        name: 'list_tables',
        description: '列出 Supabase 示例数据库中的表',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        isConcurrencySafe: true,
        isReadOnly: true,
        async execute() {
          if (preview) return '操作预览：列出 Supabase 数据表，未执行';
          return { tables: Object.keys(mockData), note: '本地示例数据' };
        },
      },
      {
        name: 'query',
        description: '查询 Supabase 示例表，支持选择字段、按单个条件过滤和限制条数',
        parameters: {
          type: 'object',
          properties: {
            table: { type: 'string', description: '表名，如 users' },
            select: { type: 'string', description: '字段名用逗号分隔，默认 * 表示全部字段' },
            where: { type: 'string', description: '格式为 字段=值，如 role=user' },
            limit: { type: 'integer', minimum: 0, description: '最多返回多少条，默认 10' },
          },
          required: ['table'],
          additionalProperties: false,
        },
        isConcurrencySafe: true,
        isReadOnly: true,
        async execute(input: { table: string; select?: string; where?: string; limit?: number }) {
          const { table, select = '*', where, limit = 10 } = input;
          if (preview) {
            const condition = where ? ` WHERE ${where}` : '';
            return `操作预览（未执行）：SELECT ${select} FROM ${table}${condition} LIMIT ${limit}`;
          }
          if (!Object.hasOwn(mockData, table)) return `找不到示例表 ${table}`;
          let matches = mockData[table];
          if (where) {
            const [field, value] = where.split('=').map((part) => part.trim());
            matches = matches.filter(
              (row) => Object.hasOwn(row, field) && String(row[field]) === value,
            );
          }

          // total 表示符合条件的总数，limit 只限制交给模型的行数。
          let rows = matches.slice(0, limit);
          if (select !== '*') {
            const fields = select.split(',').map((field) => field.trim());
            rows = rows.map((row) =>
              Object.fromEntries(fields.map((field) => [field, row[field]])),
            );
          }
          return { table, rows, total: matches.length, note: '本地示例数据' };
        },
      },
      {
        name: 'insert',
        description: '模拟向 Supabase 表插入一条记录，只展示结果，不保存数据',
        parameters: {
          type: 'object',
          properties: {
            table: { type: 'string', description: '表名' },
            data: { type: 'object', description: '要插入的记录' },
          },
          required: ['table', 'data'],
          additionalProperties: false,
        },
        // 按写操作注册，让已有的工具调度器等其他读写结束后再执行。
        isConcurrencySafe: false,
        isReadOnly: false,
        async execute({ table, data }: { table: string; data: Record<string, unknown> }) {
          if (preview) return { table, data, note: '插入操作预览，未执行' };
          if (!Object.hasOwn(mockData, table)) return `找不到示例表 ${table}`;
          const inserted = { id: mockData[table].length + 1, ...data };
          return { table, inserted, note: '模拟插入，未保存数据' };
        },
      },
    ]);
  },

  destroy(log) {
    log('示例插件已停止');
  },
};
