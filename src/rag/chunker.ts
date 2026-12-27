// 课程以约 256 tokens 为目标。这里按字符粗分，优先保留完整段落和句子。
const TARGET = 256 * 4;

export function chunkDocument(text: string): string[] {
  const chunks: string[] = [];
  let current = '';
  function flush() {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  }

  for (const paragraph of text.replaceAll('\r\n', '\n').split(/\n\s*\n/)) {
    if (!paragraph.trim()) continue;
    if (current.length + 2 + paragraph.length > TARGET) flush();
    if (current) current += '\n\n';
    const sentences =
      paragraph.length > TARGET ? paragraph.split(/(?<=[。！？.!?\n])/) : [paragraph];
    for (const sentence of sentences) {
      if (current.length + sentence.length > TARGET) flush();
      // 没有标点的长文本也要能分块。按完整字符遍历，避免拆开 emoji。
      for (const char of sentence) {
        if (current.length + char.length > TARGET) flush();
        current += char;
      }
    }
  }
  flush();
  return chunks;
}

// 中文通常没有空格。入库、搜索和去重都用同一个分词器。
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
export function tokenize(text: string) {
  const words: string[] = [];
  for (const part of segmenter.segment(text.toLowerCase())) {
    if (part.isWordLike) words.push(part.segment);
  }
  return words;
}
