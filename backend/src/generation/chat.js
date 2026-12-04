import { config } from '../config.js';
import { getLLM } from '../llm/index.js';
import { citationsFor, formatSources, normalizeCitations, sourceRef } from '../retrieval/citations.js';
import { isBroadQuestion } from '../retrieval/intent.js';
import { isLowConfidence, retrieve } from '../retrieval/retrieve.js';
import { selectRepresentative } from './coverage.js';
import { loadNotebookChunks } from './notebook.js';
import { CHAT_SYSTEM, CONDENSE_SYSTEM } from './prompts.js';

const MAX_HISTORY_TURNS = 6;
const OVERVIEW_TOKENS = 2400;

const NOT_FOUND = {
  th: 'ไม่พบข้อมูลที่ตอบคำถามนี้ในเอกสารของคุณ ลองถามด้วยคำอื่น หรือเพิ่มเอกสารที่เกี่ยวข้อง',
  en: "I couldn't find anything in your sources that answers this. Try rephrasing, or add a document that covers it.",
};
const isThai = (s) => /[฀-๿]/.test(s);

/**
 * Follow-up questions ("why does it do that?") retrieve badly on their own. With history
 * present, the question is rewritten into a standalone query. Slow providers (agy) skip the
 * extra LLM round-trip and use the previous user turn as context instead.
 */
async function standaloneQuery(llm, message, history, signal) {
  const prior = history.filter((m) => m.role === 'user').slice(-2).map((m) => m.content);
  if (!prior.length) return message;
  const mode = config.retrieval.queryRewrite;
  if (mode === 'off' || (mode === 'auto' && llm.slow)) return `${prior.at(-1)}\n${message}`;
  try {
    const convo = history.slice(-4).map((m) => `${m.role}: ${m.content.slice(0, 600)}`).join('\n');
    const { text } = await llm.chat({
      tier: 'fast',
      system: CONDENSE_SYSTEM,
      messages: [{ role: 'user', content: `${convo}\nuser: ${message}\n\nStandalone query:` }],
      temperature: 0,
      maxTokens: 120,
      signal,
    });
    return text.split('\n')[0].trim() || message;
  } catch {
    return `${prior.at(-1)}\n${message}`;
  }
}

/**
 * Retrieval-augmented chat over a notebook. Yields NDJSON-ready events:
 *   status -> sources (what the model will see) -> delta* -> done (validated citations)
 */
export async function* chatWithSources({ notebookId, message, history = [], documentIds = null, signal }) {
  const llm = getLLM();
  const started = performance.now();

  yield { type: 'status', stage: 'rewrite' };
  const query = await standaloneQuery(llm, message, history, signal);

  yield { type: 'status', stage: 'retrieve', query };
  const broad = isBroadQuestion(message);
  const result = broad ? await overview(notebookId, documentIds) : await retrieve({ notebookId, query, documentIds });
  const chunks = result.chunks;
  yield {
    type: 'sources',
    query,
    strategy: broad ? 'overview' : 'search',
    sources: chunks.map((c, i) => ({ ...sourceRef(c, i + 1), ranks: c.ranks ?? {}, relevance: c.scores?.rerank ?? null })),
    timings: result.timings,
    stats: result.stats,
  };

  if (!chunks.length || (!broad && isLowConfidence(result))) {
    const text = NOT_FOUND[isThai(message) ? 'th' : 'en'];
    yield { type: 'delta', text };
    yield { type: 'done', answer: text, citations: [], grounded: false, retrieval: { query, strategy: 'search', timings: result.timings } };
    return;
  }

  yield { type: 'status', stage: 'generate' };
  const messages = [
    ...history.slice(-MAX_HISTORY_TURNS * 2).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content).slice(0, 4000) })),
    { role: 'user', content: `<sources>\n${formatSources(chunks)}\n</sources>\n\nQuestion: ${message}` },
  ];

  let raw = '';
  const genStart = performance.now();
  for await (const delta of llm.stream({ system: CHAT_SYSTEM, messages, temperature: 0.2, maxTokens: 1500, signal })) {
    raw += delta;
    yield { type: 'delta', text: delta };
  }
  const { text, used } = normalizeCitations(raw, chunks.length);
  yield {
    type: 'done',
    answer: text,
    citations: citationsFor(used, chunks),
    grounded: used.length > 0,
    retrieval: {
      query,
      strategy: broad ? 'overview' : 'search',
      timings: { ...result.timings, generate: Math.round(performance.now() - genStart), total: Math.round(performance.now() - started) },
    },
  };
}

/** Whole-notebook questions: a k-means coverage sample in reading order instead of a search. */
async function overview(notebookId, documentIds) {
  const started = performance.now();
  const all = await loadNotebookChunks(notebookId, documentIds);
  const { chunks, clusters } = selectRepresentative(all, OVERVIEW_TOKENS);
  return {
    chunks: chunks.map(({ embedding, ...c }) => c),
    timings: { overview: Math.round(performance.now() - started) },
    stats: { strategy: 'overview', clusters, chunks: all.length },
  };
}
