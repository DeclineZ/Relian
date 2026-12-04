// End-to-end retrieval on a real PDF, with an in-memory Postgres (PGlite + pgvector) and a
// deterministic embedder, so it runs offline in a couple of seconds.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { migrate, openDb, setDb } from '../src/db/index.js';
import { ingestPdf } from '../src/ingest/index.js';
import { termFrequencies } from '../src/ingest/text.js';
import { setEmbedder } from '../src/retrieval/embeddings.js';
import { setReranker } from '../src/retrieval/reranker.js';
import { retrieve } from '../src/retrieval/retrieve.js';
import { BM25_B, BM25_K1, bm25Search } from '../src/retrieval/search.js';
import { HashEmbedder, overlapReranker } from './helpers/fakes.js';

const NOTEBOOK = 'test-notebook';
let db;
let documentId;

before(async () => {
  const embedder = new HashEmbedder(64);
  db = await openDb({ url: null, dataDir: null });
  await migrate(db, { dimensions: 64, embeddingModel: embedder.id });
  setDb(db);
  setEmbedder(embedder);
  setReranker(overlapReranker);
  const buffer = fs.readFileSync(new URL('./fixtures/water-cycle.pdf', import.meta.url));
  const { document } = await ingestPdf({ notebookId: NOTEBOOK, filename: 'water-cycle.pdf', buffer });
  documentId = document.id;
});

after(async () => {
  await db?.close?.();
});

test('ingestion stores page-aware chunks', async () => {
  const chunks = await db.query('SELECT page_start, page_end, heading, content FROM chunks WHERE notebook_id = $1 ORDER BY chunk_index', [NOTEBOOK]);
  assert.ok(chunks.length >= 4, `expected several chunks, got ${chunks.length}`);
  assert.ok(chunks.every((c) => c.page_start >= 1 && c.page_end >= c.page_start));
  assert.ok(chunks.some((c) => /Condensation/.test(c.heading ?? '')));
});

test('re-uploading the same PDF is deduplicated', async () => {
  const buffer = fs.readFileSync(new URL('./fixtures/water-cycle.pdf', import.meta.url));
  const { duplicate, document } = await ingestPdf({ notebookId: NOTEBOOK, filename: 'copy.pdf', buffer });
  assert.equal(duplicate, true);
  assert.equal(document.id, documentId);
});

/** Textbook Okapi BM25 in plain JS, as an oracle for the SQL implementation. */
function bm25Reference(docs, query) {
  const n = docs.length;
  const tfs = docs.map((d) => termFrequencies(`${d.heading ?? ''} ${d.content}`));
  const lengths = tfs.map((tf) => [...tf.values()].reduce((s, x) => s + x, 0));
  const avgdl = lengths.reduce((s, x) => s + x, 0) / n;
  const scores = docs.map((d, i) => {
    let score = 0;
    for (const [term, qtf] of termFrequencies(query)) {
      const df = tfs.filter((tf) => tf.has(term)).length;
      const tf = tfs[i].get(term) ?? 0;
      if (!df || !tf) continue;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      score += qtf * idf * (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + (BM25_B * lengths[i]) / avgdl));
    }
    return { id: d.id, score };
  });
  return scores.filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
}

test('BM25 in SQL matches the reference implementation', async () => {
  const docs = await db.query('SELECT id, heading, content FROM chunks WHERE notebook_id = $1', [NOTEBOOK]);
  for (const query of ['water vapour cools into clouds', 'groundwater infiltration and runoff', 'evaporation evaporation sun']) {
    const expected = bm25Reference(docs, query);
    const actual = await bm25Search(db, { notebookId: NOTEBOOK, query, limit: 50 });
    assert.equal(actual.length, expected.length, query);
    actual.forEach((row, i) => {
      assert.ok(Math.abs(row.score - expected[i].score) < 1e-6, `${query}: score ${row.score} vs ${expected[i].score}`);
    });
    assert.equal(actual[0].id, expected[0].id);
  }
});

test('BM25 statistics are scoped to the selected documents', async () => {
  const none = await bm25Search(db, { notebookId: NOTEBOOK, query: 'evaporation', limit: 5, documentIds: ['00000000-0000-0000-0000-000000000000'] });
  assert.equal(none.length, 0);
  const other = await bm25Search(db, { notebookId: 'another-notebook', query: 'evaporation', limit: 5 });
  assert.equal(other.length, 0);
});

test('hybrid retrieval finds the right section and page', async () => {
  const result = await retrieve({ notebookId: NOTEBOOK, query: 'How do clouds form from condensation?', topK: 3 });
  assert.ok(result.chunks.length > 0);
  const top = result.chunks[0];
  assert.match(top.heading ?? top.content, /Condensation/);
  assert.ok(top.ranks.vector || top.ranks.bm25);
  assert.ok(top.pageStart >= 1);
  for (const stage of ['vector', 'bm25', 'rerank']) assert.equal(typeof result.timings[stage], 'number', stage);
});

test('each retrieval mode works on its own', async () => {
  for (const mode of ['vector', 'bm25']) {
    const { chunks } = await retrieve({ notebookId: NOTEBOOK, query: 'precipitation rain snow hail', mode, rerank: false, topK: 2 });
    assert.ok(chunks.length > 0, mode);
    assert.match(chunks.map((c) => c.content).join(' '), /precipitation/i, mode);
  }
});
