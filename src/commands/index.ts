import type { MemoryStore } from '../memory/store';
import type { UsageTracker } from '../usage/tracker';
import { contextCommands } from './context';
import { memoryCommands } from './memory';

interface CommandContext {
  tracker: UsageTracker;
  memoryStore: MemoryStore;
  showContext: () => void;
}

export type CommandHandler = (cmd: string, ctx: CommandContext) => boolean;

// 命令返回 true 表示已经处理，只有未识别的输入才交给模型。
// 这里返回一个函数。它会记住传入的 ctx，所以每次处理输入都能访问同一份记忆和用量统计。
export function createDispatcher(ctx: CommandContext) {
  const handlers = [contextCommands, memoryCommands];
  return (input: string) => {
    // 只去掉开头的斜杠。例如 /memory search Vue 变成 memory search Vue。
    const cmd = input.replace(/^\//, '');
    // some 遇到第一个返回 true 的处理函数就停止。全部返回 false 时，入口会把输入当作普通对话。
    return handlers.some(handle => handle(cmd, ctx));
  };
}
