import type { MemoryEntry } from './store';

export interface SearchHit {
  entry: MemoryEntry;
  score: number;
}

// 记忆通常只有几句话。中文按字匹配，英文和数字连在一起算一个词。
// 例如“用 Vue_3 写”会拆成 ['用', 'vue_3', '写']。
function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9_]+|\p{Script=Han}/gu) ?? [];
}

const K1 = 1.5;
const B = 0.75;

export function bm25Search(entries: MemoryEntry[], query: string, topK = 5): SearchHit[] {
  const terms = tokenize(query);
  if (!entries.length || !terms.length || topK <= 0) return [];

  // 1. 每条记忆拼成一段文字再分词。名称重复三次、摘要两次，让它们比正文更重要。
  const docs = entries.map(({ name, description, content }) => {
    return tokenize(`${name} ${name} ${name} ${description} ${description} ${content}`);
  });

  // 2. df 统计有多少条记忆提到某个词。用 Set 去重，同一条里出现十次也只算一条。
  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const word of new Set(doc)) {
      df.set(word, (df.get(word) ?? 0) + 1);
    }
  }

  // 3. 给每条记忆打分。tf 是查询词在这一条里出现的次数，越少见的词，idf 越高。
  const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length;
  const hits = entries.map((entry, i) => {
    const doc = docs[i];
    let score = 0;
    for (const word of terms) {
      const tf = doc.filter((token) => token === word).length;
      if (tf === 0) continue;
      const frequency = df.get(word) ?? 0;
      const idf = Math.log(1 + (docs.length - frequency + 0.5) / (frequency + 0.5));
      // 长记忆更容易碰巧命中，所以要根据它和平均长度的差距调整分数。
      const lengthFactor = 1 - B + (B * doc.length) / averageLength;
      score += (idf * tf * (K1 + 1)) / (tf + K1 * lengthFactor);
    }
    return { entry, score };
  });
  return hits
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}
