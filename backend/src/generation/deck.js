import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { getLLM } from '../llm/index.js';
import { formatSources, normalizeCitations, pageLabel, resolveSourceIds } from '../retrieval/citations.js';
import { findImage } from '../util/images.js';
import { selectRepresentative } from './coverage.js';
import { cleanMermaid } from './mermaid.js';
import { languageOf, listDocuments, loadNotebookChunks } from './notebook.js';
import { CardsSchema, OverviewSchema, QuizSchema, cardsPrompt, overviewPrompt, quizPrompt } from './prompts.js';

const escapeAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Replace [S#] markers in summary HTML with page-citation chips the UI can open. */
export function linkSummaryCitations(html, chunks) {
  const { text } = normalizeCitations(html, chunks.length);
  return text.replace(/\[S(\d+)\]/g, (_, n) => {
    const c = chunks[Number(n) - 1];
    return `<sup class="cite" data-chunk-id="${c.id}" data-document-id="${c.documentId}" data-page="${c.pageStart}" title="${escapeAttr(`${c.filename}, ${pageLabel(c)}`)}">${escapeAttr(pageLabel(c))}</sup>`;
  });
}

/**
 * Generate a full study deck (summary + concept map, flashcards, Bloom-levelled quiz)
 * from a notebook's indexed sources. Overview, cards and quiz are three independent
 * structured-output calls over the same coverage-selected context, run in parallel.
 */
export async function generateDeck({ notebookId, documentIds = null, prefs = {}, onProgress = () => {}, signal }) {
  const llm = getLLM();
  const documents = (await listDocuments(notebookId)).filter((d) => !documentIds?.length || documentIds.includes(d.id));
  if (!documents.length) throw Object.assign(new Error('This notebook has no indexed sources yet.'), { status: 400 });
  const allChunks = await loadNotebookChunks(notebookId, documentIds);
  const { chunks, clusters } = selectRepresentative(allChunks, config.generation.contextTokens);
  const language = languageOf(documents);
  const sources = formatSources(chunks);
  onProgress({
    stage: 'select',
    message: `Selected ${chunks.length} of ${allChunks.length} passages covering ${clusters} topic${clusters === 1 ? '' : 's'}`,
    progress: 0.05,
  });

  const run = async (label, prompt, schema, maxTokens) => {
    const result = await llm.json({
      system: prompt.system,
      prompt: `<sources>\n${sources}\n</sources>\n\n${prompt.instructions}`,
      schema,
      maxTokens,
      temperature: 0.4,
      signal,
    });
    onProgress({ stage: 'generate', message: `${label} ready`, done: label });
    return result;
  };

  onProgress({ stage: 'generate', message: `Writing summary, flashcards and quiz with ${llm.name}`, progress: 0.1 });
  const [overview, cardSet, quizSet] = await Promise.all([
    run('Summary', overviewPrompt({ language }), OverviewSchema, 6000),
    run('Flashcards', cardsPrompt({ language, count: config.generation.cards, prefs }), CardsSchema, 6000),
    run('Quiz', quizPrompt({ language, count: config.generation.quiz }), QuizSchema, 6000),
  ]);

  onProgress({ stage: 'images', message: 'Finding illustrations', progress: 0.9 });
  const now = Date.now();
  const cards = await Promise.all(
    cardSet.cards
      .filter((c) => c.question?.trim() && c.answer?.trim())
      .slice(0, config.generation.cards + 4)
      .map(async (c) => {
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
      }),
  );

  const quiz = quizSet.questions
    .filter((q) => q.question?.trim() && q.ideal_answer?.trim())
    .map((q) => ({
      id: randomUUID(),
      question: q.question.trim(),
      answer: normalizeCitations(q.ideal_answer, 0).text.trim(),
      key_points: (q.key_points ?? []).filter(Boolean).slice(0, 6),
      bloom: q.bloom,
      citations: resolveSourceIds(q.sources, chunks),
      repetition: 0,
      interval: 0,
      efactor: 2.5,
      nextReview: now,
    }));

  let summaryHtml = linkSummaryCitations(overview.summary_html ?? '', chunks);
  const diagram = cleanMermaid(overview.mermaid);
  if (diagram) summaryHtml += `\n<div class="mermaid">\n${diagram}\n</div>`;

  return {
    id: notebookId,
    notebookId,
    name: overview.title?.trim() || '📚 Study Deck',
    description: overview.description?.trim() ?? '',
    studied: false,
    total: cards.length,
    learned: 0,
    due: cards.length,
    cards,
    quiz,
    summaryHtml,
    language,
    sources: documents.map((d) => ({ id: d.id, filename: d.filename, pageCount: d.pageCount, chunkCount: d.chunkCount })),
    generatedWith: { provider: llm.name, model: config.llm.model },
    createdAt: new Date(now).toISOString(),
  };
}
