import express from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { customRateLimiter } from '../middleware/limiter.js';
import { ingestPdf } from '../src/ingest/index.js';
import { generateDeck } from '../src/generation/deck.js';
import { explainCard, relatedCards } from '../src/generation/assist.js';
import { openNdjson } from '../src/http/stream.js';
import { isValidId, uploadPdf } from '../src/http/upload.js';

const router = express.Router();
const generateLimiter = customRateLimiter(5, 60 * 60 * 1000);
const queryLimiter = customRateLimiter(60, 60 * 1000);

function parsePrefs(raw) {
  try {
    const prefs = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw ?? {};
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return {};
    return Object.fromEntries(Object.entries(prefs).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)).slice(0, 8));
  } catch {
    return {};
  }
}

/** Map sub-task progress into one 0..1 bar: indexing is the first 45%, generation the rest. */
function progressReporter(send) {
  let generated = 0;
  return {
    ingest: (e) => send({ type: 'progress', ...e, progress: 0.45 * (e.progress ?? 0) }),
    generate: (e) => {
      if (e.done) generated++;
      const progress = e.done ? 0.5 + 0.13 * generated : e.progress !== undefined ? 0.45 + 0.55 * e.progress : undefined;
      send({ type: 'progress', ...e, ...(progress !== undefined ? { progress } : {}) });
    },
  };
}

async function runGeneration({ out, notebookId, file, prefs, documentIds }) {
  const report = progressReporter(out.send.bind(out));
  if (file) {
    const { document } = await ingestPdf({
      notebookId,
      filename: file.originalname,
      buffer: file.buffer,
      onProgress: report.ingest,
    });
    out.send({ type: 'document', document });
  }
  return generateDeck({ notebookId, documentIds, prefs, onProgress: report.generate, signal: out.signal });
}

/**
 * Upload a PDF -> index it into a new notebook -> generate a deck.
 * ?stream=1 streams NDJSON progress events and ends with {type:"deck"}; otherwise returns the deck as JSON.
 */
router.post('/generate-deck', generateLimiter, uploadPdf, async (req, res) => {
  const notebookId = isValidId(req.body.notebookId) ? req.body.notebookId : randomUUID();
  const prefs = parsePrefs(req.body.learningPrefs);
  if (req.query.stream === '1') {
    const out = openNdjson(req, res);
    try {
      const deck = await runGeneration({ out, notebookId, file: req.file, prefs });
      out.send({ type: 'deck', deck });
      out.end();
    } catch (err) {
      out.fail(err);
    }
    return;
  }
  const deck = await runGeneration({ out: { send() {}, signal: undefined }, notebookId, file: req.file, prefs });
  res.json(deck);
});

const RegenerateBody = z.object({
  documentIds: z.array(z.string().uuid()).max(50).optional(),
  learningPrefs: z.any().optional(),
});

/** Regenerate a deck from sources already in a notebook (e.g. after adding PDFs). Streams NDJSON. */
router.post('/notebooks/:id/generate', generateLimiter, async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid notebook id' });
  const body = RegenerateBody.parse(req.body ?? {});
  const out = openNdjson(req, res);
  try {
    const deck = await runGeneration({
      out, notebookId: req.params.id, prefs: parsePrefs(body.learningPrefs), documentIds: body.documentIds,
    });
    out.send({ type: 'deck', deck });
    out.end();
  } catch (err) {
    out.fail(err);
  }
});

const CardBody = z.object({
  question: z.string().trim().min(1).max(1000),
  answer: z.string().trim().min(1).max(2000),
  notebookId: z.string().refine(isValidId).optional(),
});

router.post('/explanation', queryLimiter, async (req, res) => {
  const body = CardBody.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: 'Invalid or oversized input parameters.' });
  res.json(await explainCard(body.data));
});

router.post('/related-cards', queryLimiter, async (req, res) => {
  const body = CardBody.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: 'Invalid or oversized input parameters.' });
  res.json(await relatedCards(body.data));
});

export default router;
