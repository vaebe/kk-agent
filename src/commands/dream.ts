import type { Command } from './types';

// /dream 相当于帮用户发出下面这段话。接下来还是普通的 Agent Loop，
// 由模型根据体检报告决定调用哪些 memory 操作。
const DREAM_PROMPT = [
  '请整理记忆库，按以下三步执行：',
  '1. 用 memory lint 查看问题和正文预览，不必逐条 read。',
  '2. 根据报告整理记忆：',
  '   - 路径已失效且长期未用的，用 delete 删除。',
  '   - 同名且内容重复的，先用 save 保存合并结果，再 delete 多余的文件。',
  '   - 内容有效但摘要不准确的，用原来的 type 和 name 重新 save。',
  '3. 总结这次删除、合并和更新了哪些记忆。',
  'read 和 delete 要传报告中的 filename。',
].join('\n');

export const dreamCommand: Command = {
  name: 'dream',
  description: '调用模型整理记忆，可能修改或删除',
  allowBare: true,
  confirmCompletion: true,
  async execute({ runTurn, log }) {
    if (!runTurn) throw new Error('整理记忆需要连接聊天模型');
    log('[dream] 开始整理记忆...');
    await runTurn(DREAM_PROMPT);
    log('[dream] 本轮整理结束');
  },
};
