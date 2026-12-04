/**
 * Schema for notebooks (one per deck), their source PDFs, and the retrieval index.
 *
 * `chunk_terms` is an inverted index (term -> chunk, term frequency) that lets plain
 * Postgres compute Okapi BM25 in SQL. Postgres' built-in ts_rank is not BM25 and its
 * parsers cannot segment Thai, so terms are produced in Node with ICU word segmentation
 * (Intl.Segmenter) and stored here. This works on any Postgres, including Supabase,
 * without extensions such as pg_search.
 */
export function schemaSql(dimensions) {
  if (!Number.isInteger(dimensions) || dimensions <= 0) {
    throw new Error(`Invalid embedding dimensions: ${dimensions}`);
  }
  return `
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS meta (
  key   text PRIMARY KEY,
  value text NOT NULL
);

CREATE TABLE IF NOT EXISTS notebooks (
  id         text PRIMARY KEY,
  title      text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS documents (
  id          uuid PRIMARY KEY,
  notebook_id text NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  filename    text NOT NULL,
  title       text,
  language    text,
  sha256      text NOT NULL,
  bytes       integer NOT NULL DEFAULT 0,
  page_count  integer NOT NULL DEFAULT 0,
  chunk_count integer NOT NULL DEFAULT 0,
  status      text NOT NULL DEFAULT 'processing',
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notebook_id, sha256)
);

CREATE TABLE IF NOT EXISTS document_files (
  document_id uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  content     bytea NOT NULL
);

CREATE TABLE IF NOT EXISTS pages (
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_number integer NOT NULL,
  content     text NOT NULL,
  PRIMARY KEY (document_id, page_number)
);

CREATE TABLE IF NOT EXISTS chunks (
  id          uuid PRIMARY KEY,
  notebook_id text NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL,
  content     text NOT NULL,
  heading     text,
  page_start  integer NOT NULL,
  page_end    integer NOT NULL,
  token_count integer NOT NULL,
  term_count  integer,
  embedding   vector(${dimensions})
);
-- BM25 document length = number of indexed terms (added after v2.0; NULL rows fall back to token_count).
ALTER TABLE chunks ADD COLUMN IF NOT EXISTS term_count integer;
CREATE INDEX IF NOT EXISTS chunks_notebook_idx ON chunks (notebook_id, document_id, chunk_index);
CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw ON chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS chunk_terms (
  chunk_id    uuid NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
  notebook_id text NOT NULL,
  term        text NOT NULL,
  tf          integer NOT NULL,
  PRIMARY KEY (chunk_id, term)
);
CREATE INDEX IF NOT EXISTS chunk_terms_lookup_idx ON chunk_terms (notebook_id, term);
`;
}
