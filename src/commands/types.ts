import type { Log } from '../log';
import type { MemoryStore } from '../memory/store';
import type { KnowledgeBase } from '../rag/knowledge-base';
import type { UsageTracker } from '../usage/tracker';

export interface CommandContext {
  log: Log;
  tracker: UsageTracker;
  memoryStore: MemoryStore;
  kb?: KnowledgeBase;
  showContext: () => void;
  showDebug?: () => void;
  runTurn?: (prompt: string) => Promise<void>;
}

export type CommandServices = Omit<CommandContext, 'log' | 'runTurn'> & { log?: Log };

export type DispatchResult = 'handled' | 'chat' | 'exit';

export interface Argument {
  kind: 'word' | 'text' | 'path';
  label: string;
  optional?: boolean;
  choices?: string[];
  // 候选只用于补全。手动输入未加载的插件名时，仍交给业务函数给出具体提示。
  suggest?: () => string[] | Promise<string[]>;
}

export interface Command {
  name: string;
  description: string;
  aliases?: string[]; // 从根命令开始的别名，例如 /搜记忆
  ignoreCase?: boolean;
  allowBare?: boolean;
  confirmCompletion?: boolean; // 通过菜单补全命令名后，再按一次回车才执行
  children?: Command[];
  argument?: Argument;
  execute(ctx: CommandContext, value: string): void | 'exit' | Promise<void>;
}
