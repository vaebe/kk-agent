import { tokenize } from './chunker';
import type { Embed } from './embedder';
import type { Hit, SqliteVectorStore } from './sqlite-store';

interface Result extends Hit {
  vectorScore: number;
  keywordScore: number;
}

// 两段文字共有的词越多，重复度越高。完全相同是 1，完全不同是 0。
function similarity(a: Set<string>, b: Set<string>) {
  let common = 0;
  for (const word of a) if (b.has(word)) common++;
  return common / (a.size + b.size - common || 1);
}

const stopWords = new Set([
  '的',
  '了',
  '在',
  '是',
  '和',
  '吗',
  '呢',
  '如何',
  '怎么',
  '什么',
  '请问',
  'the',
  'is',
  'a',
  'of',
]);

export async function hybridSearch(
  store: SqliteVectorStore,
  embed: Embed,
  query: string,
  topK = 5,
  useHash = false,
) {
  if (!Number.isInteger(topK) || topK < 1 || topK > 10)
    throw new Error('top_k 需要是 1 到 10 的整数');
  const words = [...new Set(tokenize(query))].filter((word) => !stopWords.has(word));
  if (!words.length || !store.status().size) return [];

  // 每条路径先多取几条，给后面的合并、去重留出选择余地。
  const limit = topK * 4;
  const [vector] = await embed([query]);
  // 本地哈希可能把不同的词放进同一维，需要核对原文。语义模型则允许同义词命中。
  const semantic = store.vectorSearch(vector, limit).filter((hit) => {
    if (!(hit.score > 0)) return false;
    if (!useHash) return true;
    const terms = new Set(tokenize(hit.text));
    return words.some((word) => terms.has(word));
  });
  const keywords = store.keywordSearch(words, limit);
  const merged = new Map<number, Result>();

  // SQLite 的 BM25 值可能非常小，分别按各自最高分归一化，再按片段编号合并。
  for (const [hits, key] of [
    [semantic, 'vectorScore'],
    [keywords, 'keywordScore'],
  ] as const) {
    const best = hits[0]?.score;
    for (const hit of hits) {
      const result = merged.get(hit.id) ?? { ...hit, vectorScore: 0, keywordScore: 0 };
      result[key] = hit.score / best;
      result.score = 0.7 * result.vectorScore + 0.3 * result.keywordScore;
      merged.set(hit.id, result);
    }
  }

  // MMR：每选出一条，就降低与它内容重复的候选项的优先级。
  const candidates = [...merged.values()].map((hit) => ({
    hit,
    terms: new Set(tokenize(hit.text)),
    overlap: 0,
  }));
  const selected: Result[] = [];
  while (candidates.length && selected.length < topK) {
    const rank = (c: (typeof candidates)[number]) => 0.7 * c.hit.score - 0.3 * c.overlap;
    candidates.sort((a, b) => rank(b) - rank(a));
    const next = candidates.shift()!;
    if (selected.some((item) => item.text === next.hit.text)) continue;
    selected.push(next.hit);
    for (const other of candidates) {
      other.overlap = Math.max(other.overlap, similarity(next.terms, other.terms));
    }
  }
  return selected;
}
