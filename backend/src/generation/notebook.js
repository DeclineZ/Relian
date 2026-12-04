import { getDb } from '../db/index.js';
import { toChunk } from '../retrieval/retrieve.js';
import { toDocument } from '../ingest/index.js';

const LANGUAGE_NAMES = { th: 'Thai', en: 'English' };

export async function listDocuments(notebookId) {
  const db = await getDb();
  const rows = await db.query(
    `SELECT * FROM documents WHERE notebook_id = $1 AND status = 'ready' ORDER BY created_at`,
    [notebookId],
  );
  return rows.map(toDocument);
}

export async function loadNotebookChunks(notebookId, documentIds = null) {
  const db = await getDb();
  const rows = await db.query(
    `SELECT c.id, c.document_id, c.chunk_index, c.content, c.heading, c.page_start, c.page_end, c.token_count,
            c.embedding::text AS embedding, d.filename
     FROM chunks c JOIN documents d ON d.id = c.document_id
     WHERE c.notebook_id = $1 AND ($2::uuid[] IS NULL OR c.document_id = ANY($2::uuid[]))
     ORDER BY d.created_at, c.chunk_index`,
    [notebookId, documentIds?.length ? documentIds : null],
  );
  return rows.map((r) => ({ ...toChunk(r), tokenCount: r.token_count }));
}

/** Output language for generated material: the dominant language of the selected sources. */
export function languageOf(documents) {
  const counts = {};
  for (const d of documents) counts[d.language] = (counts[d.language] ?? 0) + d.chunkCount;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
  return LANGUAGE_NAMES[top] ?? 'the same language as the sources';
}

export async function getChunk(chunkId) {
  const db = await getDb();
  const [row] = await db.query(
    `SELECT c.id, c.document_id, c.chunk_index, c.content, c.heading, c.page_start, c.page_end, d.filename, c.notebook_id
     FROM chunks c JOIN documents d ON d.id = c.document_id WHERE c.id = $1`,
    [chunkId],
  );
  return row ? { ...toChunk(row), notebookId: row.notebook_id } : null;
}

export async function getChunks(chunkIds) {
  const ids = (chunkIds ?? []).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (!ids.length) return [];
  const db = await getDb();
  const rows = await db.query(
    `SELECT c.id, c.document_id, c.chunk_index, c.content, c.heading, c.page_start, c.page_end, d.filename
     FROM chunks c JOIN documents d ON d.id = c.document_id WHERE c.id = ANY($1::uuid[])`,
    [ids],
  );
  return rows.map(toChunk);
}
