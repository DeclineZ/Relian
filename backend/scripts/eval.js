#!/usr/bin/env node
/**
 * Retrieval evaluation: how often does each retriever put the passage that answers a
 * question at the top?
 *
 *   npm run eval                                  # hand-labelled fixture questions (offline)
 *   npm run eval -- --pdf notes.pdf --synthetic 40 # LLM-written questions over your own PDF
 *   npm run eval -- --k 10 --verbose
 *
 * A retrieved passage counts as relevant when it comes from the right document and contains
 * the question's evidence phrase (whitespace-insensitive), so labels survive re-chunking.
 * Every configuration runs against the same index, built with the real embedding model and
 * reranker, in a throwaway in-memory database.
 *
 * Metrics: Hit@k (answer passage in the top k), MRR@k (mean reciprocal rank), Page@1 (top
 * passage is on the labelled page), and median latency.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { BACKEND_ROOT, config } from '../src/config.js';
import { migrate, openDb, setDb } from '../src/db/index.js';
import { ingestPdf } from '../src/ingest/index.js';
import { detectLanguage } from '../src/ingest/text.js';
import { getEmbedder } from '../src/retrieval/embeddings.js';
import { getReranker } from '../src/retrieval/reranker.js';
import { retrieve } from '../src/retrieval/retrieve.js';
import { loadNotebookChunks } from '../src/generation/notebook.js';

const { values: args } = parseArgs({
  options: {
    dataset: { type: 'string', default: 'eval/datasets/fixtures.json' },
    pdf: { type: 'string', multiple: true },
    synthetic: { type: 'string' },
    k: { type: 'string', default: '5' },
    verbose: { type: 'boolean', default: false },
  },
});

const K = Number(args.k);
const NOTEBOOK = 'eval';
const RESULTS_DIR = path.join(BACKEND_ROOT, 'eval', 'results');

const CONFIGS = [
  { name: 'Vector (pgvector HNSW)', mode: 'vector', rerank: false },
  { name: 'BM25 (SQL)', mode: 'bm25', rerank: false },
  { name: 'Hybrid (RRF)', mode: 'hybrid', rerank: false },
  { name: 'Hybrid + cross-encoder rerank', mode: 'hybrid', rerank: true },
];

const squash = (s) => (s ?? '').normalize('NFC').replace(/\s+/g, '').toLowerCase();

async function main() {
  const embedder = getEmbedder();
  const db = await openDb({ url: null, dataDir: null });
  await migrate(db, { dimensions: await embedder.dimensions(), embeddingModel: embedder.id });
  setDb(db);

  const { documents, questions, label } = args.pdf?.length ? await syntheticDataset() : loadDataset();
  console.log(`\nIndexing ${documents.length} document(s) with ${embedder.id}…`);
  const filenames = new Map();
  for (const doc of documents) {
    const buffer = fs.readFileSync(path.resolve(BACKEND_ROOT, doc.path));
    const started = performance.now();
    const { document } = await ingestPdf({ notebookId: NOTEBOOK, filename: path.basename(doc.path), buffer });
    filenames.set(doc.id, document.filename);
    console.log(`  ${document.filename}: ${document.pageCount} pages -> ${document.chunkCount} chunks (${Math.round(performance.now() - started)} ms)`);
  }
  if (args.pdf?.length && args.synthetic) Object.assign(questions, await syntheticQuestions(documents, filenames));

  const reranker = getReranker();
  // Warm models so the first query's latency isn't model loading.
  await embedder.embed(['warm up'], 'query');
  await reranker?.score('warm up', ['warm up']);

  console.log(`\nEvaluating ${questions.length} questions (${label}), k = ${K}\n`);
  const results = [];
  for (const cfg of CONFIGS) {
    if (cfg.rerank && !reranker) continue;
    const perQuestion = [];
    for (const item of questions) {
      const started = performance.now();
      const { chunks } = await retrieve({ notebookId: NOTEBOOK, query: item.q, mode: cfg.mode, rerank: cfg.rerank, diversify: false, topK: K });
      const ms = performance.now() - started;
      const wantFile = filenames.get(item.doc);
      const rank = chunks.findIndex((c) => c.filename === wantFile && squash(`${c.heading ?? ''}${c.content}`).includes(squash(item.evidence))) + 1;
      const top = chunks[0];
      const pageHit = Boolean(top && item.page && top.filename === wantFile && top.pageStart <= item.page && item.page <= top.pageEnd);
      perQuestion.push({ q: item.q, lang: item.lang, rank, pageHit, ms, top: top ? `${top.filename} p.${top.pageStart}: ${top.content.slice(0, 70)}` : null });
    }
    results.push({ ...cfg, metrics: summarize(perQuestion), byLanguage: byLanguage(perQuestion), perQuestion });
  }

  printReport(results, questions.length, label);
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = {
    createdAt: new Date().toISOString(),
    dataset: label,
    k: K,
    embeddingModel: embedder.id,
    reranker: reranker?.name ?? null,
    chunking: config.chunking,
    retrieval: config.retrieval,
    results: results.map(({ perQuestion, ...r }) => ({ ...r, perQuestion })),
  };
  fs.writeFileSync(path.join(RESULTS_DIR, `eval-${stamp}.json`), JSON.stringify(out, null, 2));
  fs.writeFileSync(path.join(RESULTS_DIR, 'latest.md'), markdownTable(results, questions.length, label));
  console.log(`\nSaved eval/results/eval-${stamp}.json and eval/results/latest.md`);
  await db.close?.();
}

function loadDataset() {
  const file = path.resolve(BACKEND_ROOT, args.dataset);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const questions = data.questions.map((q) => ({ ...q, lang: detectLanguage(q.q).code }));
  return { documents: data.documents, questions, label: path.basename(file) };
}

async function syntheticDataset() {
  const documents = args.pdf.map((p, i) => ({ id: `doc${i + 1}`, path: path.resolve(p) }));
  if (!args.synthetic) throw new Error('With --pdf, pass --synthetic <n> to generate questions.');
  return { documents, questions: [], label: `synthetic over ${documents.map((d) => path.basename(d.path)).join(', ')}` };
}

/**
 * LLM-written questions: for a sample of chunks, ask for a question the passage answers,
 * worded differently from the passage, plus a short verbatim evidence quote. Cached per
 * PDF set + model so repeated runs compare retrievers on identical questions.
 */
async function syntheticQuestions(documents, filenames) {
  const { getLLM } = await import('../src/llm/index.js');
  const llm = getLLM();
  const n = Number(args.synthetic);
  const hash = createHash('sha256');
  for (const d of documents) hash.update(fs.readFileSync(d.path));
  hash.update(`${config.llm.model}|${n}|${config.chunking.maxTokens}`);
  const cacheFile = path.join(RESULTS_DIR, `synthetic-${hash.digest('hex').slice(0, 12)}.json`);
  if (fs.existsSync(cacheFile)) {
    console.log(`Using cached questions from ${path.relative(BACKEND_ROOT, cacheFile)}`);
    return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  }

  const chunks = await loadNotebookChunks(NOTEBOOK);
  const byFile = new Map([...filenames].map(([id, f]) => [f, id]));
  const sample = chunks.filter((c) => c.tokenCount >= 40).sort(() => Math.random() - 0.5).slice(0, n);
  const Schema = z.object({
    question: z.string().describe('A question a student might ask that this passage answers'),
    evidence: z.string().describe('A short exact quote (3-10 words) copied from the passage that answers it'),
  });
  console.log(`Generating ${sample.length} synthetic questions with ${llm.name}…`);
  const questions = [];
  for (const c of sample) {
    try {
      const out = await llm.json({
        system: 'You write retrieval test questions. Write in the same language as the passage. Paraphrase: avoid reusing distinctive words from the passage in the question.',
        prompt: `<passage>\n${c.content}\n</passage>`,
        schema: Schema,
        temperature: 0.4,
        maxTokens: 400,
      });
      if (!squash(c.content).includes(squash(out.evidence))) continue; // evidence must be verbatim
      questions.push({ doc: byFile.get(c.filename), page: c.pageStart, evidence: out.evidence, q: out.question, lang: detectLanguage(out.question).code });
      process.stdout.write('.');
    } catch (err) {
      process.stdout.write('x');
      if (args.verbose) console.warn(err.message);
    }
  }
  console.log();
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(questions, null, 2));
  return questions;
}

function summarize(rows) {
  const n = rows.length || 1;
  const hit = (k) => rows.filter((r) => r.rank > 0 && r.rank <= k).length / n;
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  return {
    hit1: hit(1),
    hit3: hit(3),
    hitK: hit(K),
    mrr: rows.reduce((s, r) => s + (r.rank > 0 ? 1 / r.rank : 0), 0) / n,
    page1: rows.filter((r) => r.pageHit).length / n,
    p50ms: ms[Math.floor(ms.length / 2)] ?? 0,
  };
}

function byLanguage(rows) {
  const langs = [...new Set(rows.map((r) => r.lang))];
  return Object.fromEntries(langs.map((l) => [l, summarize(rows.filter((r) => r.lang === l))]));
}

const pct = (x) => `${(x * 100).toFixed(1)}%`;

function markdownTable(results, count, label) {
  const langs = [...new Set(results.flatMap((r) => Object.keys(r.byLanguage)))];
  const lines = [
    `Retrieval on ${count} questions (${label}), k = ${K}`,
    '',
    `| Retriever | Hit@1 | Hit@3 | Hit@${K} | MRR@${K} | Page@1 | ${langs.map((l) => `Hit@1 (${l})`).join(' | ')} | p50 latency |`,
    `|---|---:|---:|---:|---:|---:|${langs.map(() => '---:|').join('')}---:|`,
    ...results.map((r) => {
      const m = r.metrics;
      return `| ${r.name} | ${pct(m.hit1)} | ${pct(m.hit3)} | ${pct(m.hitK)} | ${m.mrr.toFixed(3)} | ${pct(m.page1)} | ${langs.map((l) => pct(r.byLanguage[l]?.hit1 ?? 0)).join(' | ')} | ${Math.round(m.p50ms)} ms |`;
    }),
  ];
  return `${lines.join('\n')}\n`;
}

function printReport(results, count, label) {
  console.log(markdownTable(results, count, label));
  if (!args.verbose) return;
  for (const r of results) {
    const misses = r.perQuestion.filter((q) => q.rank !== 1);
    if (!misses.length) continue;
    console.log(`\n${r.name}: ${misses.length} question(s) not ranked first`);
    for (const m of misses) console.log(`  [${m.rank || '-'}] ${m.q}\n      top: ${m.top}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
