import type { CommandRegistry } from './registry';
import type { Command } from './types';

export function systemCommands(registry: CommandRegistry): Command[] {
  return [
    {
      name: 'help',
      description: '查看所有命令',
      execute({ log }) {
        log(
          registry
            .list()
            .map((c) => `${c.usage}  ${c.description}`)
            .join('\n'),
        );
      },
    },
    {
      name: 'debug',
      description: '工具统计和提示词管道',
      execute({ showDebug }) {
        showDebug?.();
      },
    },
    {
      name: 'exit',
      description: '退出 Mini Agent',
      allowBare: true,
      execute() {
        return 'exit';
      },
    },
  ];
}
