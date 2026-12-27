import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import type { ToolDefinition } from './registry';

const runShell = promisify(exec);

export const bashTool: ToolDefinition = {
  name: 'bash',
  description: '执行 shell 命令并返回输出。适合运行脚本、检查环境、执行构建等操作',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的 shell 命令' },
    },
    required: ['command'],
    additionalProperties: false,
  },
  isConcurrencySafe: false,
  isReadOnly: false,
  maxResultChars: 3000,
  // 异步等待子进程，执行期间终端还能处理按键。
  execute: async ({ command }: { command: string }, signal) => {
    try {
      const task = runShell(command, { signal, timeout: 10000, maxBuffer: 1024 * 1024 });
      task.child.stdin?.end();
      const { stdout } = await task;
      return stdout || '(命令执行成功，无输出)';
    } catch (err: any) {
      signal?.throwIfAborted();
      return `命令执行失败 (exit ${err.code || 1}):\n${err.stderr || err.stdout || err.message}`;
    }
  },
};
