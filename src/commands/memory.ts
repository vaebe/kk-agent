import { formatLint, formatMemories, formatSearch } from '../tools/memory-tools';
import type { Command } from './types';

export const memoryCommands: Command[] = [
  {
    name: 'memory',
    description: '查看或搜索记忆',
    allowBare: true,
    ignoreCase: true,
    execute({ memoryStore, log }) {
      // 列表和警告用同一批条目，避免重复读取磁盘。
      const entries = memoryStore.list();
      log(formatMemories(entries, memoryStore.lint(entries)));
    },
    children: [
      {
        name: 'search',
        description: '搜索记忆',
        aliases: ['搜记忆'],
        allowBare: true,
        ignoreCase: true,
        argument: { kind: 'text', label: '关键词' },
        execute({ memoryStore, log }, query) {
          log(formatSearch(memoryStore.search(query)));
        },
      },
    ],
  },
  {
    name: 'lint',
    description: '本地检查记忆',
    allowBare: true,
    ignoreCase: true,
    execute({ memoryStore, log }) {
      log(formatLint(memoryStore.lint()));
    },
  },
];
