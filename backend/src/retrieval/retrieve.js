import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { fromSqlVector } from '../util/vec.js';
import { getEmbedder } from './embeddings.js';
import { getReranker } from './reranker.js';
import { bm25Search, vectorSearch } from './search.js';
import { mmr, reciprocalRankFusion } from './fusion.js';

/**
 * Hybrid retrieval pipeline:
 *
 *   query ─┬─ embed ── pgvector HNSW (cosine) ──┐
 *          └─ ICU tokenize ── BM25 (SQL) ───────┴─ RRF ─ top N ─ cross-encoder ─ MMR ─ top K
 *
 * Dense search catches paraphrases; BM25 catches exact terms, names, numbers and rare
 * jargon that embeddings blur. Fusing both then reranking is the standard recipe for
 * robust recall with high precision in the final context window.
 *
 * @param {object} opts
 * @param {string} opts.notebookId
 * @param {string} opts.query
 * @param {string[]|null} [opts.documentIds] restrict to selected sources
 * @param {'hybrid'|'vector'|'bm25'} [opts.mode]
 * @param {boolean} [opts.rerank]
 * @param {boolean} [opts.diversify] MMR on the reranked list
 * @param {number} [opts.topK]
 */
export async function retrieve({
  notebookId,
  query,
  documentIds = null,
  mode = 'hybrid',
  rerank = true,
  diversify = true,
  topK = config.retrieval.contextChunks,
  candidates = config.retrieval.candidates,
  rerankTopN = config.retrieval.rerankTopN,
}) {
  const db = await getDb();
  const timings = {};
  const time = async (name, fn) => {
    const t = performance.now();
    try {
      return await fn();
    } finally {
      timings[name] = Math.round(performance.now() - t);
    }
  };
  const docs = documentIds?.length ? documentIds : null;

  const [vector, bm25] = await Promise.all([
    mode === 'bm25' ? [] : time('vector', async () => {
      const [embedding] = await getEmbedder().embed([query], 'query');
      return vectorSearch(db, { notebookId, embedding, limit: candidates, documentIds: docs });
    }),
    mode === 'vector' ? [] : time('bm25', () => bm25Search(db, { notebookId, query, limit: candidates, documentIds: docs })),
  ]);

  const rankings = {};
  if (mode !== 'bm25') rankings.vector = vector;
  if (mode !== 'vector') rankings.bm25 = bm25;
  const fused = reciprocalRankFusion(rankings, config.retrieval.rrfK).slice(0, rerankTopN);
  if (!fused.length) return { chunks: [], timings, stats: { vector: vector.length, bm25: bm25.length, fused: 0 } };

  const rows = await loadChunks(db, fused.map((f) => f.id));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const vectorScore = new Map(vector.map((v) => [v.id, v.score]));
  const bm25Score = new Map(bm25.map((v) => [v.id, v.score]));
  let items = fused
    .filter((f) => byId.has(f.id))
    .map((f) => ({
      ...byId.get(f.id),
      ranks: f.ranks,
      scores: { rrf: f.score, vector: vectorScore.get(f.id), bm25: bm25Score.get(f.id) },
      relevance: f.score,
    }));

  const reranker = rerank ? getReranker() : null;
  if (reranker && items.length > 1) {
    const scores = await time('rerank', () => reranker.score(query, items.map((i) => i.content)));
    items.forEach((item, i) => {
      item.scores.rerank = scores[i];
      item.relevance = scores[i];
    });
    items.sort((a, b) => b.relevance - a.relevance);
  }

  const selected = diversify && items.length > topK
    ? mmr(items, topK, config.retrieval.mmrLambda)
    : items.slice(0, topK);

  return {
    chunks: selected.map(({ embedding, relevance, ...rest }) => ({ ...rest, relevance })),
    timings,
    stats: { vector: vector.length, bm25: bm25.length, fused: fused.length, reranker: reranker?.name ?? null },
  };
}

export async function loadChunks(db, ids) {
  if (!ids.length) return [];
  const rows = await db.query(
    `SELECT c.id, c.document_id, c.chunk_index, c.content, c.heading, c.page_start, c.page_end,
            c.embedding::text AS embedding, d.filename
     FROM chunks c JOIN documents d ON d.id = c.document_id
     WHERE c.id = ANY($1::uuid[])`,
    [ids],
  );
  return rows.map(toChunk);
}

export function toChunk(r) {
  return {
    id: r.id,
    documentId: r.document_id,
    chunkIndex: r.chunk_index,
    content: r.content,
    heading: r.heading,
    pageStart: r.page_start,
    pageEnd: r.page_end,
    filename: r.filename,
    embedding: r.embedding ? fromSqlVector(r.embedding) : undefined,
  };
}

/** Relevance floor check: true when even the best reranked chunk is very unlikely to help. */
export function isLowConfidence(result) {
  const best = result.chunks[0]?.scores?.rerank;
  return best !== undefined && best < config.retrieval.minRelevance;
}
