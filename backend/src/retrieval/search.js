import { termFrequencies, tokenize } from '../ingest/text.js';
import { toSqlVector } from '../util/vec.js';

export const BM25_K1 = 1.2;
export const BM25_B = 0.75;

/**
 * Okapi BM25 computed in SQL over the `chunk_terms` inverted index, scoped to a notebook
 * (and optionally a subset of its documents):
 *
 *   score(D, Q) = Σ_t  IDF(t) · tf(t,D)·(k1+1) / (tf(t,D) + k1·(1 − b + b·|D|/avgdl))
 *   IDF(t)      = ln(1 + (N − df(t) + 0.5) / (df(t) + 0.5))
 *
 * |D| is the number of indexed terms in the chunk (heading + body, stopwords removed).
 * Collection statistics (N, avgdl, df) are computed over the same scope, so scores are
 * comparable to a dedicated search engine indexing just these sources.
 */
export async function bm25Search(db, { notebookId, query, limit, documentIds = null }) {
  const qtf = termFrequencies(query);
  if (!qtf.size) return [];
  const terms = [...qtf.keys()];
  const weights = terms.map((t) => qtf.get(t));
  return db.query(
    `WITH q AS (
       SELECT term, qtf FROM unnest($2::text[], $3::int[]) AS x(term, qtf)
     ),
     scope AS (
       SELECT id, coalesce(term_count, token_count) AS doc_len FROM chunks
       WHERE notebook_id = $1 AND ($5::uuid[] IS NULL OR document_id = ANY($5::uuid[]))
     ),
     stats AS (
       SELECT count(*)::float8 AS n, greatest(avg(doc_len), 1)::float8 AS avgdl FROM scope
     ),
     postings AS (
       SELECT ct.chunk_id, ct.term, ct.tf, s.doc_len
       FROM chunk_terms ct
       JOIN q ON q.term = ct.term
       JOIN scope s ON s.id = ct.chunk_id
       WHERE ct.notebook_id = $1
     ),
     df AS (
       SELECT term, count(*)::float8 AS df FROM postings GROUP BY term
     )
     SELECT p.chunk_id AS id,
            sum(
              q.qtf * ln(1 + (stats.n - df.df + 0.5) / (df.df + 0.5))
              * (p.tf * ${BM25_K1 + 1}) / (p.tf + ${BM25_K1} * (1 - ${BM25_B} + ${BM25_B} * p.doc_len / stats.avgdl))
            )::float8 AS score
     FROM postings p
     JOIN df ON df.term = p.term
     JOIN q ON q.term = p.term
     CROSS JOIN stats
     GROUP BY p.chunk_id
     ORDER BY score DESC
     LIMIT $4`,
    [notebookId, terms, weights, limit, documentIds],
  );
}

/** Dense retrieval: cosine similarity on the HNSW index. */
export async function vectorSearch(db, { notebookId, embedding, limit, documentIds = null }) {
  const rows = await db.query(
    `SELECT id, (1 - (embedding <=> $2::vector))::float8 AS score
     FROM chunks
     WHERE notebook_id = $1 AND embedding IS NOT NULL
       AND ($4::uuid[] IS NULL OR document_id = ANY($4::uuid[]))
     ORDER BY embedding <=> $2::vector
     LIMIT $3`,
    [notebookId, toSqlVector(embedding), limit, documentIds],
  );
  // relaxed_order iterative scans may return slightly out-of-order rows.
  return rows.sort((a, b) => b.score - a.score);
}

/** Rows for chunk_terms inserts (used at ingest time). */
export function termRows(chunkId, notebookId, content) {
  return [...termFrequencies(content)].map(([term, tf]) => ({ chunkId, notebookId, term, tf }));
}

export { tokenize };
