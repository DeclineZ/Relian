#!/usr/bin/env node
/**
 * Re-embed every chunk with the currently configured EMBEDDING_MODEL (needed after switching
 * models: dimensions and similarity space change), and backfill BM25 document lengths.
 * Chunk text, pages and BM25 postings are kept; only vectors are rebuilt.
 */
import { schemaSql } from '../src/db/schema.js';
import { openDb } from '../src/db/index.js';
import { embeddingText } from '../src/ingest/index.js';
import { getEmbedder } from '../src/retrieval/embeddings.js';
import { toSqlVector } from '../src/util/vec.js';

const embedder = getEmbedder();
const dims = await embedder.dimensions();
const db = await openDb();
const [{ value: previous } = {}] = await db.query(`SELECT value FROM meta WHERE key = 'embedding_model'`).catch(() => []);
console.log(`Re-embedding with ${embedder.id} (${dims}d); index was built with ${previous ?? 'nothing yet'}.`);

await db.exec(`
  DROP INDEX IF EXISTS chunks_embedding_hnsw;
  ALTER TABLE chunks DROP COLUMN IF EXISTS embedding;
  ALTER TABLE chunks ADD COLUMN embedding vector(${dims});
`);
await db.exec(schemaSql(dims)); // recreates the HNSW index and any missing columns

const rows = await db.query(
  `SELECT c.id, c.content, c.heading, coalesce(d.title, regexp_replace(d.filename, '\.pdf$', '', 'i')) AS doc_title
   FROM chunks c JOIN documents d ON d.id = c.document_id ORDER BY c.document_id, c.chunk_index`,
);
const BATCH = 64;
for (let i = 0; i < rows.length; i += BATCH) {
  const batch = rows.slice(i, i + BATCH);
  const vectors = await embedder.embed(batch.map((r) => embeddingText(r, r.doc_title)), 'passage');
  await db.query(
    `UPDATE chunks SET embedding = x.emb::vector FROM unnest($1::uuid[], $2::text[]) AS x(id, emb) WHERE chunks.id = x.id`,
    [batch.map((r) => r.id), vectors.map(toSqlVector)],
  );
  process.stdout.write(`\r  ${Math.min(i + BATCH, rows.length)} / ${rows.length} chunks`);
}
await db.query(
  `UPDATE chunks SET term_count = t.n FROM (SELECT chunk_id, sum(tf)::int AS n FROM chunk_terms GROUP BY chunk_id) t
   WHERE chunks.id = t.chunk_id AND chunks.term_count IS NULL`,
);
await db.query(
  `INSERT INTO meta (key, value) VALUES ('embedding_model', $1), ('embedding_dim', $2)
   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
  [embedder.id, String(dims)],
);
console.log(`\nDone. ${rows.length} chunks re-embedded.`);
await db.close?.();
process.exit(0);
