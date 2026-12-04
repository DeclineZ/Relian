import { createHash, randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { getEmbedder } from '../retrieval/embeddings.js';
import { termRows } from '../retrieval/search.js';
import { toSqlVector } from '../util/vec.js';
import { semanticChunk } from './chunker.js';
import { extractPdf } from './pdf.js';
import { detectLanguage } from './text.js';

export async function ensureNotebook(db, notebookId, title = null) {
  await db.query(
    `INSERT INTO notebooks (id, title) VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET title = COALESCE(notebooks.title, EXCLUDED.title)`,
    [notebookId, title],
  );
}

/** What the embedding model sees: a contextual header + the chunk, so short chunks keep their topic. */
export function embeddingText(chunk, docTitle) {
  const header = [docTitle, chunk.heading].filter(Boolean).join(' > ');
  return header ? `${header}\n${chunk.content}` : chunk.content;
}

/**
 * Ingest one PDF into a notebook.
 * extract pages -> clean -> semantic chunks -> embed (with contextual headers) -> store
 * chunks + vectors + BM25 postings in one transaction.
 * Re-uploading the same file (same SHA-256) into the same notebook is a no-op.
 *
 * @param {{ notebookId: string, filename: string, buffer: Buffer, onProgress?: (e: object) => void }} args
 */
export async function ingestPdf({ notebookId, filename, buffer, onProgress = () => {} }) {
  const db = await getDb();
  const embedder = getEmbedder();
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  await ensureNotebook(db, notebookId);

  const [existing] = await db.query(
    `SELECT * FROM documents WHERE notebook_id = $1 AND sha256 = $2`,
    [notebookId, sha256],
  );
  if (existing?.status === 'ready') {
    onProgress({ stage: 'done', message: 'This PDF is already in the notebook', progress: 1 });
    return { document: toDocument(existing), duplicate: true };
  }
  if (existing) await db.query('DELETE FROM documents WHERE id = $1', [existing.id]);

  const documentId = randomUUID();
  await db.query(
    `INSERT INTO documents (id, notebook_id, filename, sha256, bytes, status) VALUES ($1, $2, $3, $4, $5, 'processing')`,
    [documentId, notebookId, filename, sha256, buffer.length],
  );

  try {
    onProgress({ stage: 'extract', message: 'Reading PDF pages', progress: 0.05 });
    const { pages, title, pageCount } = await extractPdf(buffer);
    const fullText = pages.join('\n\n');
    if (fullText.replace(/\s/g, '').length < 40) {
      throw Object.assign(new Error('No selectable text found in this PDF. Scanned/image-only PDFs need OCR first.'), { status: 422 });
    }
    const language = detectLanguage(fullText);
    const docTitle = title ?? filename.replace(/\.pdf$/i, '');

    onProgress({ stage: 'chunk', message: `Finding topic boundaries across ${pageCount} pages`, progress: 0.12 });
    const chunks = await semanticChunk(pages, {
      ...config.chunking,
      embed: (texts) => embedder.embed(texts, 'passage', (done, total) =>
        onProgress({ stage: 'chunk', message: `Embedding sentences ${done}/${total}`, progress: 0.12 + 0.38 * (done / total) })),
    });
    if (!chunks.length) throw Object.assign(new Error('The PDF produced no indexable text.'), { status: 422 });

    onProgress({ stage: 'embed', message: `Embedding ${chunks.length} semantic chunks`, progress: 0.5 });
    const vectors = await embedder.embed(
      chunks.map((c) => embeddingText(c, docTitle)),
      'passage',
      (done, total) => onProgress({ stage: 'embed', message: `Embedding chunks ${done}/${total}`, progress: 0.5 + 0.4 * (done / total) }),
    );

    onProgress({ stage: 'index', message: 'Writing vector + BM25 index', progress: 0.92 });
    const ids = chunks.map(() => randomUUID());
    // Headings are indexed with their chunk so section titles match lexically too.
    const termsPerChunk = chunks.map((c, i) => termRows(ids[i], notebookId, `${c.heading ?? ''} ${c.content}`));
    const postings = termsPerChunk.flat();
    await db.tx(async (t) => {
      await t.query('INSERT INTO document_files (document_id, content) VALUES ($1, $2)', [documentId, buffer]);
      await t.query(
        `INSERT INTO pages (document_id, page_number, content)
         SELECT $1, n, c FROM unnest($2::int[], $3::text[]) AS x(n, c)`,
        [documentId, pages.map((_, i) => i + 1), pages],
      );
      await t.query(
        `INSERT INTO chunks (id, notebook_id, document_id, chunk_index, content, heading, page_start, page_end, token_count, term_count, embedding)
         SELECT id, $1, $2, idx, content, heading, ps, pe, tc, trc, emb::vector
         FROM unnest($3::uuid[], $4::int[], $5::text[], $6::text[], $7::int[], $8::int[], $9::int[], $10::int[], $11::text[])
           AS x(id, idx, content, heading, ps, pe, tc, trc, emb)`,
        [
          notebookId,
          documentId,
          ids,
          chunks.map((c) => c.index),
          chunks.map((c) => c.content),
          chunks.map((c) => c.heading),
          chunks.map((c) => c.pageStart),
          chunks.map((c) => c.pageEnd),
          chunks.map((c) => c.tokenCount),
          termsPerChunk.map((rows) => rows.reduce((s, r) => s + r.tf, 0)),
          vectors.map(toSqlVector),
        ],
      );
      // BM25 postings; batched to keep parameter arrays reasonable on large documents.
      for (let i = 0; i < postings.length; i += 5000) {
        const batch = postings.slice(i, i + 5000);
        await t.query(
          `INSERT INTO chunk_terms (chunk_id, notebook_id, term, tf)
           SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::int[])`,
          [batch.map((p) => p.chunkId), batch.map((p) => p.notebookId), batch.map((p) => p.term), batch.map((p) => p.tf)],
        );
      }
      await t.query(
        `UPDATE documents SET status = 'ready', title = $2, language = $3, page_count = $4, chunk_count = $5 WHERE id = $1`,
        [documentId, docTitle, language.code, pageCount, chunks.length],
      );
    });

    const [row] = await db.query('SELECT * FROM documents WHERE id = $1', [documentId]);
    onProgress({ stage: 'indexed', message: `Indexed ${chunks.length} chunks from ${pageCount} pages`, progress: 1 });
    return { document: toDocument(row), duplicate: false };
  } catch (err) {
    // Remove the half-written document so a retry starts clean (cascades to pages/chunks).
    await db.query(`DELETE FROM documents WHERE id = $1`, [documentId]).catch(() => {});
    throw err;
  }
}

export function toDocument(r) {
  return {
    id: r.id,
    notebookId: r.notebook_id,
    filename: r.filename,
    title: r.title,
    language: r.language,
    pageCount: r.page_count,
    chunkCount: r.chunk_count,
    bytes: r.bytes,
    status: r.status,
    createdAt: r.created_at,
  };
}
