import { randomUUID } from 'node:crypto';
import { getLLM } from '../llm/index.js';
import { citationsFor, formatSources, normalizeCitations, resolveSourceIds } from '../retrieval/citations.js';
import { retrieve } from '../retrieval/retrieve.js';
import { findImage } from '../util/images.js';
import { CardsSchema, EXPLAIN_SYSTEM, relatedPrompt } from './prompts.js';

async function supportingChunks(notebookId, query, topK) {
  if (!notebookId) return [];
  try {
    return (await retrieve({ notebookId, query, topK })).chunks;
  } catch (err) {
    console.warn('[assist] retrieval failed:', err.message);
    return [];
  }
}

/** "Why is this the answer?" grounded in the notebook's sources when available. */
export async function explainCard({ question, answer, notebookId, signal }) {
  const chunks = await supportingChunks(notebookId, `${question}\n${answer}`, 4);
  const sources = chunks.length ? `<sources>\n${formatSources(chunks)}\n</sources>\n\n` : '';
  const { text } = await getLLM().chat({
    tier: chunks.length ? 'smart' : 'fast',
    system: EXPLAIN_SYSTEM,
    messages: [{ role: 'user', content: `${sources}Flashcard question: ${question}\nFlashcard answer: ${answer}` }],
    temperature: 0.2,
    maxTokens: 700,
    signal,
  });
  const { text: explanation, used } = normalizeCitations(text, chunks.length);
  return { explanation, citations: citationsFor(used, chunks) };
}

/** Follow-up cards one or two Bloom levels higher, grounded in nearby source passages. */
export async function relatedCards({ question, answer, notebookId, count = 3, signal }) {
  const chunks = await supportingChunks(notebookId, `${question}\n${answer}`, 5);
  const prompt = relatedPrompt({ count });
  const sources = chunks.length ? `<sources>\n${formatSources(chunks)}\n</sources>\n\n` : '';
  const result = await getLLM().json({
    system: chunks.length ? prompt.system : 'You are an expert educator who writes follow-up flashcards that deepen understanding.',
    prompt: `${sources}${prompt.instructions}\n\nOriginal flashcard:\nQ: ${question}\nA: ${answer}`,
    schema: CardsSchema,
    temperature: 0.6,
    maxTokens: 2500,
    signal,
  });
  const now = Date.now();
  const cards = await Promise.all(result.cards.slice(0, count).map(async (c) => {
    const image = c.needs_image ? await findImage(c.image_keyword) : null;
    return {
      id: randomUUID(),
      question: c.question.trim(),
      answer: normalizeCitations(c.answer, 0).text.trim(),
      taxonomy: c.bloom,
      keyword: c.image_keyword ?? '',
      needs_image: Boolean(image),
      image,
      citations: resolveSourceIds(c.sources, chunks),
      point: 0,
      repetition: 0,
      interval: 0,
      efactor: 2.5,
      nextReview: now,
    };
  }));
  return { cards };
}

