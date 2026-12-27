import { tokenize } from './chunker';

export const DIMS = 128;
export type Embed = (texts: string[]) => Promise<number[][]>;

const OLLAMA_MODEL = 'qwen3-embedding:4b';

export type EmbeddingConfig =
  { provider: 'ollama' } | { provider: 'local' } | { provider: 'dashscope'; apiKey: string };

export function embeddingConfig(env: NodeJS.ProcessEnv): EmbeddingConfig {
  const apiKey = env.DASHSCOPE_API_KEY?.trim();
  // 已配置百炼的项目沿用原设置。显式选择 Ollama 时，绝不回退到云端。
  const provider = env.EMBEDDING_PROVIDER?.trim() || (apiKey ? 'dashscope' : 'ollama');
  if (provider === 'ollama' || provider === 'local') return { provider };
  if (provider !== 'dashscope')
    throw new Error('EMBEDDING_PROVIDER 仅支持 ollama、local 或 dashscope');
  if (!apiKey) throw new Error('使用百炼需要配置 DASHSCOPE_API_KEY');
  return { provider, apiKey };
}

export function embeddingMode(config: EmbeddingConfig) {
  if (config.provider === 'ollama') return 'ollama-' + OLLAMA_MODEL.replace(':', '-') + '-' + DIMS;
  return config.provider === 'dashscope' ? 'text-embedding-v3' : 'local';
}

// 文档和问题都调用同一个接口，返回数组的顺序和 input 一致。
async function ollama(input: string[]) {
  const response = await fetch('http://127.0.0.1:11434/api/embed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: OLLAMA_MODEL, input, dimensions: DIMS, truncate: false }),
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  }).catch((cause) => {
    throw new Error('无法连接本机 Ollama 或请求超时，请检查 ollama serve 和端口 11434', { cause });
  });
  if (!response.ok)
    throw new Error(
      `Ollama 请求失败，HTTP ${response.status}，请用 ollama list 确认已安装 ${OLLAMA_MODEL}`,
    );
  const { embeddings } = (await response.json()) as { embeddings: number[][] };
  // 不支持 dimensions 的服务可能返回模型的原始维度，不能直接写入 128 维索引。
  if (
    !Array.isArray(embeddings) ||
    embeddings.length !== input.length ||
    embeddings.some(
      (v) =>
        !Array.isArray(v) ||
        v.length !== DIMS ||
        !v.every(Number.isFinite) ||
        v.every((n) => n === 0),
    )
  ) {
    throw new Error(
      `Ollama 应返回 ${input.length} 个有效的 ${DIMS} 维向量，请检查模型和 Ollama 版本`,
    );
  }
  return embeddings;
}

// 词哈希模式把相同词映射到相同的位置，只有词面相似度，不具备语义模型的同义词理解能力。
function localVector(text: string) {
  const vector = Array<number>(DIMS).fill(0);
  for (const word of tokenize(text)) {
    let hash = 0;
    for (const char of word) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
    vector[hash % DIMS]++;
  }
  return vector;
}

async function dashScope(apiKey: string, input: string[]) {
  const response = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'text-embedding-v3', dimensions: DIMS, input }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error('百炼向量接口请求失败，HTTP ' + response.status);
  const { data } = (await response.json()) as { data: { index: number; embedding: number[] }[] };
  const vectors = data.sort((a, b) => a.index - b.index);
  if (
    vectors.length !== input.length ||
    vectors.some(
      (v, i) =>
        v.index !== i ||
        !Array.isArray(v.embedding) ||
        v.embedding.length !== DIMS ||
        !v.embedding.every(Number.isFinite),
    )
  ) {
    throw new Error('百炼返回的向量数量或维度异常');
  }
  return vectors.map((v) => v.embedding);
}

export function createEmbedder(config: EmbeddingConfig): Embed {
  function embedBatch(batch: string[]) {
    switch (config.provider) {
      case 'ollama':
        return ollama(batch);
      case 'dashscope':
        return dashScope(config.apiKey, batch);
      case 'local':
        return batch.map(localVector);
    }
  }

  // 每个实例独立缓存。重复的段落和问题只计算一次，避免不断发送相同文本。
  const cache = new Map<string, number[]>();
  return async (texts) => {
    const result = new Map<string, number[]>();
    for (const text of texts) {
      const vector = cache.get(text);
      if (vector) result.set(text, vector);
    }
    const missing = [...new Set(texts)].filter((text) => !result.has(text));
    for (let i = 0; i < missing.length; i += 10) {
      const batch = missing.slice(i, i + 10);
      const vectors = await embedBatch(batch);
      batch.forEach((text, index) => {
        result.set(text, vectors[index]);
        cache.set(text, vectors[index]);
        if (cache.size > 512) cache.delete(cache.keys().next().value!);
      });
    }
    return texts.map((text) => result.get(text)!);
  };
}
