import express from 'express';
import { z } from 'zod';
import { customRateLimiter } from '../middleware/limiter.js';
import { getDb } from '../src/db/index.js';
import { ingestPdf } from '../src/ingest/index.js';
import { chatWithSources } from '../src/generation/chat.js';
import { getChunk, listDocuments } from '../src/generation/notebook.js';
import { retrieve } from '../src/retrieval/retrieve.js';
import { sourceRef } from '../src/retrieval/citations.js';
import { openNdjson } from '../src/http/stream.js';
import { isValidId, uploadPdf } from '../src/http/upload.js';

const router = express.Router();
const uploadLimiter = customRateLimiter(10, 60 * 60 * 1000);
const chatLimiter = customRateLimiter(30, 60 * 1000);

const UUID = /^[0-9a-f-]{36}$/i;

router.param('id', (req, res, next, id) => (isValidId(id) ? next() : res.status(400).json({ error: 'Invalid notebook id' })));

router.get('/notebooks/:id', async (req, res) => {
  res.json({ id: req.params.id, documents: await listDocuments(req.params.id) });
});

router.delete('/notebooks/:id', async (req, res) => {
  const db = await getDb();
  await db.query('DELETE FROM notebooks WHERE id = $1', [req.params.id]);
  res.status(204).end();
});

/** Add a PDF source to a notebook. Streams NDJSON progress, ends with {type:"document"}. */
router.post('/notebooks/:id/documents', uploadLimiter, uploadPdf, async (req, res) => {
  const out = openNdjson(req, res);
  try {
    const { document, duplicate } = await ingestPdf({
      notebookId: req.params.id,
      filename: req.file.originalname,
      buffer: req.file.buffer,
      onProgress: (e) => out.send({ type: 'progress', ...e }),
    });
    out.send({ type: 'document', document, duplicate });
    out.end();
  } catch (err) {
    out.fail(err);
  }
});

router.delete('/notebooks/:id/documents/:docId', async (req, res) => {
  if (!UUID.test(req.params.docId)) return res.status(400).json({ error: 'Invalid document id' });
  const db = await getDb();
  await db.query('DELETE FROM documents WHERE id = $1 AND notebook_id = $2', [req.params.docId, req.params.id]);
  res.status(204).end();
});

/** The original PDF, so citations can open it at the cited page (…/file#page=N). */
router.get('/documents/:docId/file', async (req, res) => {
  if (!UUID.test(req.params.docId)) return res.status(400).json({ error: 'Invalid document id' });
  const db = await getDb();
  const [row] = await db.query(
    `SELECT d.filename, f.content FROM documents d JOIN document_files f ON f.document_id = d.id WHERE d.id = $1`,
    [req.params.docId],
  );
  if (!row) return res.status(404).json({ error: 'Document not found' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(Buffer.from(row.content));
});

router.get('/chunks/:chunkId', async (req, res) => {
  if (!UUID.test(req.params.chunkId)) return res.status(400).json({ error: 'Invalid chunk id' });
  const chunk = await getChunk(req.params.chunkId);
  if (!chunk) return res.status(404).json({ error: 'Source passage not found' });
  const { embedding, ...rest } = chunk;
  res.json(rest);
});

const SearchBody = z.object({
  query: z.string().trim().min(1).max(1000),
  mode: z.enum(['hybrid', 'vector', 'bm25']).default('hybrid'),
  rerank: z.boolean().default(true),
  topK: z.number().int().min(1).max(20).default(8),
  documentIds: z.array(z.string().uuid()).max(50).optional(),
});

/** Retrieval inspector: see what each stage returns for a query (used by the UI and eval). */
router.post('/notebooks/:id/search', chatLimiter, async (req, res) => {
  const body = SearchBody.parse(req.body ?? {});
  const result = await retrieve({ notebookId: req.params.id, ...body, diversify: body.mode === 'hybrid' });
  res.json({
    query: body.query,
    mode: body.mode,
    timings: result.timings,
    stats: result.stats,
    results: result.chunks.map((c, i) => ({ ...sourceRef(c, i + 1), content: c.content, ranks: c.ranks, scores: c.scores })),
  });
});

const ChatBody = z.object({
  message: z.string().trim().min(1).max(2000),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(8000) })).max(40).default([]),
  documentIds: z.array(z.string().uuid()).max(50).optional(),
});

/** Grounded chat with citations. Streams NDJSON: status, sources, delta*, done. */
router.post('/notebooks/:id/chat', chatLimiter, async (req, res) => {
  const body = ChatBody.parse(req.body ?? {});
  const out = openNdjson(req, res);
  try {
    for await (const event of chatWithSources({ notebookId: req.params.id, ...body, signal: out.signal })) {
      if (out.signal.aborted) break;
      out.send(event);
    }
    out.end();
  } catch (err) {
    out.fail(err);
  }
});

export default router;
