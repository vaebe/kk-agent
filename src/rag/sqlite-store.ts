import { DatabaseSync } from 'node:sqlite';
import { load } from 'sqlite-vec';
import { tokenize } from './chunker';
import { DIMS } from './embedder';

export interface Hit {
  id: number;
  source: string;
  text: string;
  position: number;
  score: number;
}

export class SqliteVectorStore {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { allowExtension: true });
    load(this.db);
    this.db.enableLoadExtension(false);
    // 三张表共用同一个编号。原文用来展示，vec 找向量近邻，fts 找关键词。
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chunks(
        id INTEGER PRIMARY KEY, source TEXT NOT NULL, position INTEGER NOT NULL,
        text TEXT NOT NULL, digest TEXT NOT NULL, UNIQUE(source, position)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vec USING vec0(embedding float[${DIMS}] distance_metric=cosine);
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(words);
    `);
  }

  status() {
    const rows = this.db
      .prepare('SELECT source, count(*) AS n FROM chunks GROUP BY source ORDER BY source')
      .all();
    return {
      sources: rows.map((r) => String(r.source)),
      size: rows.reduce((sum, r) => sum + Number(r.n), 0),
    };
  }

  unchanged(source: string, digest: string) {
    return !!this.db
      .prepare('SELECT 1 FROM chunks WHERE source=? AND digest=? LIMIT 1')
      .get(source, digest);
  }

  // 重新导入短文档时，旧文档末尾的片段也要删除。中途失败则三张表一起回滚。
  replace(source: string, digest: string, texts: string[], vectors: number[][]) {
    const insert = this.db.prepare(
      'INSERT INTO chunks(source,position,text,digest) VALUES(?,?,?,?)',
    );
    const vec = this.db.prepare('INSERT INTO chunks_vec(rowid,embedding) VALUES(?,?)');
    const fts = this.db.prepare('INSERT INTO chunks_fts(rowid,words) VALUES(?,?)');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const table of ['chunks_vec', 'chunks_fts']) {
        this.db
          .prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT id FROM chunks WHERE source=?)`)
          .run(source);
      }
      this.db.prepare('DELETE FROM chunks WHERE source=?').run(source);
      texts.forEach((text, index) => {
        const id = BigInt(insert.run(source, index + 1, text, digest).lastInsertRowid);
        vec.run(id, new Float32Array(vectors[index]));
        fts.run(id, tokenize(text).join(' '));
      });
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Node SQLite 返回通用行对象，在数据库边界转换为搜索用的统一格式。
  private hit(row: Record<string, unknown>): Hit {
    return {
      id: Number(row.id),
      source: String(row.source),
      text: String(row.text),
      position: Number(row.position),
      score: Number(row.score),
    };
  }

  vectorSearch(vector: number[], limit: number) {
    // 余弦距离越小越相似，转成越大越好的分数。
    return this.db
      .prepare(
        `
      SELECT c.id, c.source, c.text, c.position, 1-v.distance AS score
      FROM chunks_vec v JOIN chunks c ON c.id=v.rowid
      WHERE v.embedding MATCH ? AND k=? ORDER BY v.distance
    `,
      )
      .all(new Float32Array(vector), BigInt(limit))
      .map(this.hit);
  }

  keywordSearch(words: string[], limit: number) {
    // 每个词加引号，用户输入的 AND、OR 等只作为普通关键词。
    const expression = words.map((word) => '"' + word.replaceAll('"', '""') + '"').join(' OR ');
    return this.db
      .prepare(
        `
      SELECT c.id, c.source, c.text, c.position, -bm25(chunks_fts) AS score
      FROM chunks_fts JOIN chunks c ON c.id=chunks_fts.rowid
      WHERE chunks_fts MATCH ? ORDER BY score DESC LIMIT ?
    `,
      )
      .all(expression, limit)
      .map(this.hit);
  }

  close() {
    this.db.close();
  }
}
