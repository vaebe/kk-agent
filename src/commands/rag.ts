import type { CommandHandler } from './index';

export const ragCommands: CommandHandler = async (cmd, { kb }) => {
  if (!kb) return false;
  if (/^rag$/i.test(cmd)) {
    const { sources, size } = kb.status();
    console.log(`[知识库] ${kb.mode} · ${size} 个片段，${sources.length} 个来源`);
    for (const source of sources) console.log('  ' + source);
    return true;
  }

  // 和课程一样支持 ingest docs/example.md，也允许带 /。文件名里的空格和大小写原样保留。
  const match = cmd.match(/^ingest(?:\s+(.+))?$/i);
  if (!match) return false;
  try {
    console.log(match[1] ? await kb.ingest(match[1]) : '用法 /ingest 文件路径');
  } catch (error) {
    console.error('[导入失败]', error instanceof Error ? error.message : error);
  }
  return true;
};
