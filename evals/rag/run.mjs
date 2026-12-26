// 在仓库根目录运行 node --import tsx evals/rag/run.mjs。只调用本机 Ollama。
import { readFileSync, writeFileSync, mkdtempSync, rmSync, cpSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { createEmbedder } from '../../src/rag/embedder.ts';
import { hybridSearch } from '../../src/rag/search.ts';
import { SqliteVectorStore } from '../../src/rag/sqlite-store.ts';
import { chunkDocument } from '../../src/rag/chunker.ts';

const dir = resolve('evals/rag');
const lines = file => readFileSync(join(dir, file), 'utf8').trim().split(/\r?\n/);
const docs = new Map();
const questions = [];
for (const line of lines('cases.txt')) {
  const [id, body, exact, paraphrase] = line.split('|');
  const text = body.startsWith('@') ? readFileSync(body.slice(1), 'utf8') : body;
  const chunks = chunkDocument(text);
  assert.equal(chunks.length, 1);
  docs.set(id, chunks[0]);
  questions.push({ group: '直接', q: exact, expected: [id] }, { group: '改写', q: paraphrase, expected: [id] });
}
for (const [i, line] of lines('extra.txt').entries()) {
  const [ids, q] = line.split('|');
  questions.push({ group: ['干扰','多文档','无关','缺事实'][Math.floor(i/10)], q, expected: ids === '-' ? [] : ids.split(',') });
}
assert.equal(docs.size, 30);
assert.equal(new Set(questions.map(row => row.q)).size, 100);
for (const row of questions) for (const id of row.expected) assert.ok(docs.has(id));

// 实际 128 维基线直接使用项目源码。其他参数只改临时副本，复用同一套分词、MMR 和 SQLite 查询。
const tmp = mkdtempSync(join(dir, '.trial-'));
function variant(file, before, after) {
  const path = join(tmp, file);
  const source = readFileSync(path, 'utf8');
  assert.ok(source.includes(before), '源码变动，请检查实验参数 ' + before);
  writeFileSync(path, source.replace(before, after));
}
const load = file => import(pathToFileURL(join(tmp, file)).href);
const results = {};
try {
  cpSync('src/rag', tmp, { recursive: true });
  variant('embedder.ts', 'DIMS = 128', 'DIMS = 1024');
  const weight = '0.7 * result.vectorScore + 0.3 * result.keywordScore';
  const search = readFileSync(join(tmp, 'search.ts'), 'utf8');
  for (const [file, edit] of [
    ['equal', s => s.replace(weight, '0.5 * result.vectorScore + 0.5 * result.keywordScore')],
    ['vector', s => s.replace('store.keywordSearch(words, limit)', '[]')],
    ['bm25', s => s.replace('const [vector] = await embed([query]);', '').replace('store.vectorSearch(vector, limit)', '[]')],
  ]) {
    assert.notEqual(edit(search), search);
    writeFileSync(join(tmp, file + '.ts'), edit(search));
  }
  const methods = [['70/30', hybridSearch], ['50/50', (await load('equal.ts')).hybridSearch],
    ['向量', (await load('vector.ts')).hybridSearch], ['BM25', (await load('bm25.ts')).hybridSearch]];
  for (const dims of [128,1024]) {
    const Store = dims === 128 ? SqliteVectorStore : (await load('sqlite-store.ts')).SqliteVectorStore;
    const embed = (dims === 128 ? createEmbedder : (await load('embedder.ts')).createEmbedder)({provider:'ollama'});
    const store = new Store(join(tmp, dims + '.db'));
    try {
      const vectors = await embed([...docs.values()]);
      assert.equal(vectors[0].length,dims);
      let i = 0;
      for (const [id,text] of docs) store.replace(id, id, [text], [vectors[i++]]);
      for (const [label, fn] of methods) {
        if (label === 'BM25' && dims !== 128) continue;
        const key = label === 'BM25' ? label : dims + ' ' + label;
        const rows = results[key] = [];
        for (const question of questions) {
          const start = performance.now();
          const hits = await fn(store, embed, question.q, 5);
          const ms = performance.now() - start;
          const sources = hits.map(h => h.source);
          const rank = sources.findIndex(id => question.expected.includes(id)) + 1;
          const recall = question.expected.filter(id => sources.includes(id)).length / question.expected.length;
          rows.push({...question, sources, rank, recall, topScore:hits[0]?.score, ms:label === '70/30' ? ms : null});
        }
        console.log(key, rows.filter(r=>r.rank===1).length, 'Top1 / 80');
      }
    } finally {store.close()}
  }
} finally {rmSync(tmp,{recursive:true,force:true})}
writeFileSync(join(dir,'results.json'),JSON.stringify(results,null,2));
const summary = ['# Mini Agent 本地检索评估','','Qwen3-Embedding-4B · SQLite + sqlite-vec + FTS5 · 30 篇单片段文档（2 篇项目文档、28 篇构造样例）。80 道可答题，20 道无答案题。仅测试检索。','','|维度与向量/关键词权重|首位命中 /80|前五命中 /80|平均召回@5|MRR@5|双篇找全 /10|无答案仍返回 /20|','|---|---:|---:|---:|---:|---:|---:|'];
for (const [key,rows] of Object.entries(results)) {
  const ok = rows.filter(r=>r.expected.length);
  const count = fn => ok.filter(fn).length;
  const mean = fn => ok.reduce((sum,r)=>sum+fn(r),0)/ok.length;
  summary.push('| '+[key,count(r=>r.rank===1),count(r=>r.rank>0),(mean(r=>r.recall)*100).toFixed(1)+'%',mean(r=>r.rank?1/r.rank:0).toFixed(3),count(r=>r.expected.length===2&&r.recall===1),rows.filter(r=>!r.expected.length&&r.sources.length).length].join(' | ')+' |');
}
summary.push('', '各组使用相同的 MMR 和 Top 5。首位或前五命中只要求找到任一正确来源，双篇找全要求两份都在前五。无答案题不参与命中率和召回率。');
for (const dims of [128,1024]) {
  const rows = results[dims+' 70/30'];
  const times = rows.map(r=>r.ms).sort((a,b)=>a-b);
  summary.push('', '## '+dims+' 维 70/30','','模型预热后，100 次不同问题逐条查询，含向量生成和检索。中位数 '+times[49].toFixed(1)+' ms，P95 '+times[94].toFixed(1)+' ms。','');
  for (const group of new Set(rows.map(r=>r.group))) {
    const part = rows.filter(r=>r.group===group);
    summary.push('- '+group+' '+(part[0].expected.length?'首位命中 '+part.filter(r=>r.rank===1).length:'未返回片段 '+part.filter(r=>!r.sources.length).length)+'/'+part.length);
  }
  summary.push('', '### 首位未命中或多文档未找全','');
  for (const r of rows.filter(r=>r.expected.length&&(r.rank!==1||r.recall<1))) summary.push('- '+r.q+' 预期 '+r.expected.join('、')+'，实际前五 '+r.sources.join('、'));
}
summary.push('','## 复测','','在仓库根目录运行 `node --import tsx evals/rag/run.mjs`，需要本机 Ollama 运行 qwen3-embedding:4b。结果覆盖本目录 report.md 和 results.json。测试数据库在结束后清除。');
console.log(summary.join('\n'));
writeFileSync(join(dir,'report.md'),summary.join('\n')+'\n');
