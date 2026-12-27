import { consoleLog, type Log } from '../log';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { chunkDocument, tokenize } from './chunker';
import { createEmbedder, embeddingMode, type EmbeddingConfig } from './embedder';
import { hybridSearch } from './search';
import { SqliteVectorStore } from './sqlite-store';

// 启动导入、终端命令和模型工具共用同一套导入逻辑。
export function createKnowledgeBase(root: string, config: EmbeddingConfig) {
  const base = realpathSync(root);
  const dir = join(base, '.rag');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // 不同模型生成的向量即使长度相同，含义也不同，不能混在同一张表里检索。
  const mode = embeddingMode(config);
  const store = new SqliteVectorStore(join(dir, mode + '.db'));
  const embed = createEmbedder(config);

  async function ingest(path: string) {
    const file = realpathSync(resolve(base, path));
    const source = relative(base, file).split(sep).join('/');
    // 先解析符号链接再检查路径，防止误导入项目外文件或 .memory 等私有目录。
    const outside = isAbsolute(source) || source.split('/').some((part) => part.startsWith('.'));
    if (outside || !/\.(md|txt|markdown)$/i.test(source) || !statSync(file).isFile()) {
      throw new Error('请提供项目内的 Markdown 或纯文本文件');
    }
    const text = readFileSync(file, 'utf8');
    // 用内容指纹判断文件是否变化，重启时跳过已处理的文档。
    const digest = createHash('sha256').update(text).digest('hex');
    if (store.unchanged(source, digest)) return `${source} 内容未改变，跳过导入`;

    const chunks = chunkDocument(text).filter((chunk) => tokenize(chunk).length);
    // 等向量全部生成后才替换原有文档，接口失败时旧版本仍然可查。
    const vectors = await embed(chunks);
    store.replace(source, digest, chunks, vectors);
    return `已导入 ${source}，共 ${chunks.length} 个片段`;
  }

  async function syncDocs(log: Log = consoleLog) {
    const docs = join(base, 'docs');
    const paths = existsSync(docs)
      ? readdirSync(docs, { withFileTypes: true })
          .filter((file) => file.isFile() && /\.md$/i.test(file.name))
          .map((file) => 'docs/' + file.name)
      : [];
    for (const source of store.status().sources) {
      if (dirname(source) === 'docs' && /\.md$/i.test(source) && !paths.includes(source)) {
        store.replace(source, '', [], []);
      }
    }
    for (const path of paths) {
      try {
        await ingest(path);
      } catch (error) {
        log(`[知识库] ${path} 导入失败`, error);
      }
    }
  }

  return {
    mode,
    ingest,
    syncDocs,
    status: () => store.status(),
    search: (query: string, topK?: number) =>
      hybridSearch(store, embed, query, topK, config.provider === 'local'),
    close: () => store.close(),
  };
}

export type KnowledgeBase = ReturnType<typeof createKnowledgeBase>;
