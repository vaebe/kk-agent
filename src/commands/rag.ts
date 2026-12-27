import { globby } from 'globby';
import type { Command } from './types';

export const ragCommands: Command[] = [
  {
    name: 'rag',
    description: '查看知识库',
    allowBare: true,
    ignoreCase: true,
    execute({ kb, log }) {
      if (!kb) return log('知识库未启用');
      const { sources, size } = kb.status();
      log(`[知识库] ${kb.mode} · ${size} 个片段，${sources.length} 个来源`);
      for (const source of sources) log('  ' + source);
    },
  },
  {
    name: 'ingest',
    description: '导入文档',
    allowBare: true,
    ignoreCase: true,
    argument: {
      kind: 'path',
      label: '文件路径',
      suggest: () =>
        globby('**/*.{md,markdown,txt}', {
          gitignore: true,
          followSymbolicLinks: false,
          caseSensitiveMatch: false,
          ignore: ['**/node_modules/**'],
        }).catch(() => []),
    },
    async execute({ kb, log }, path) {
      if (!kb) return log('知识库未启用');
      try {
        log(await kb.ingest(path));
      } catch (error) {
        log('[导入失败]', error);
      }
    },
  },
];
