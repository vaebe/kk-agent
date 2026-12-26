import { formatMemories } from '../tools/memory-tools';
import type { CommandHandler } from './index';

export const memoryCommands: CommandHandler = (cmd, { memoryStore }) => {
  if (/^memory$/i.test(cmd)) {
    console.log(formatMemories(memoryStore.list()));
    return true;
  }
  // 例如输入 memory search Vue TS，search[1] 就是“Vue TS”。
  // 关键词部分允许为空，这样漏写关键词时仍能在本地提示用法，避免把命令发给模型。
  const search = cmd.match(/^memory\s+search(?:\s+(.*))?$/i);
  if (!search) return false;
  const query = search[1]?.trim();
  console.log(query ? formatMemories(memoryStore.search(query)) : '用法 /memory search 关键词');
  return true;
};
