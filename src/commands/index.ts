import type { MemoryStore } from '../memory/store';
import type { UsageTracker } from '../usage/tracker';
import { contextCommands } from './context';
import { memoryCommands } from './memory';
import type { KnowledgeBase } from '../rag/knowledge-base';
import { ragCommands } from './rag';

interface CommandContext {
  kb?: KnowledgeBase;
  tracker: UsageTracker;
  memoryStore: MemoryStore;
  showContext: () => void;
}

export type CommandHandler = (cmd: string, ctx: CommandContext) => boolean | Promise<boolean>;

// 命令返回 true 表示已经处理，只有未识别的输入才交给模型。
// 这里返回一个函数。它会记住传入的 ctx，所以每次处理输入都能访问同一份记忆和用量统计。
export function createDispatcher(ctx: CommandContext) {
  const handlers = [contextCommands, memoryCommands, ragCommands];
  return async (input: string) => {
    // 只去掉开头的斜杠。例如 /memory search Vue 变成 memory search Vue。
    const cmd = input.replace(/^\//, '');
    // 导入文档可能需要等待向量接口。逐个等待结果，避免把 Promise 当成 true。
    for (const handle of handlers) {
      if (await handle(cmd, ctx)) return true;
    }
    return false;
  };
}
