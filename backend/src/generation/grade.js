import { getLLM } from '../llm/index.js';
import { formatSources, sourceRef } from '../retrieval/citations.js';
import { retrieve } from '../retrieval/retrieve.js';
import { getChunks } from './notebook.js';
import { GRADE_SYSTEM, GradeSchema } from './prompts.js';

const STATUS_CREDIT = { covered: 1, partial: 0.5, missing: 0 };
const MISCONCEPTION_PENALTY = 10;

/**
 * Score from the rubric, not from the model's gut: the LLM classifies each key point as
 * covered / partial / missing (with evidence quoted from the answer) and the percentage is
 * computed deterministically. That keeps grades consistent between attempts and explainable.
 * Without key points (hand-written quizzes) the model's holistic score is used.
 */
export function scoreFromRubric(grade, keyPointCount) {
  const judged = grade.key_points ?? [];
  if (!keyPointCount || !judged.length) return Math.round(grade.holistic_score);
  const credit = judged.slice(0, keyPointCount).reduce((s, k) => s + (STATUS_CREDIT[k.status] ?? 0), 0);
  const pct = (100 * credit) / keyPointCount - MISCONCEPTION_PENALTY * (grade.misconceptions?.length ?? 0);
  return Math.max(0, Math.min(100, Math.round(pct)));
}

/** SM-2 response quality (0-5) from a percentage, so quiz answers schedule their own reviews. */
export function qualityFromPercent(pct) {
  if (pct >= 90) return 5;
  if (pct >= 75) return 4;
  if (pct >= 60) return 3;
  if (pct >= 40) return 2;
  if (pct >= 20) return 1;
  return 0;
}

export async function gradeAnswer({ question, answer, keyPoints = [], studentAnswer, notebookId, chunkIds = [], signal }) {
  let chunks = await getChunks(chunkIds).catch(() => []);
  if (!chunks.length && notebookId) {
    chunks = (await retrieve({ notebookId, query: `${question}\n${answer}`, topK: 3 }).catch(() => ({ chunks: [] }))).chunks;
  }
  const reference = chunks.length ? `<sources>\n${formatSources(chunks)}\n</sources>\n\n` : '';
  const prompt = `${reference}QUESTION: ${question}

REFERENCE ANSWER: ${answer}

RUBRIC KEY POINTS:
${keyPoints.length ? keyPoints.map((k, i) => `${i + 1}. ${k}`).join('\n') : '(none - judge against the reference answer)'}

STUDENT ANSWER:
${studentAnswer}`;

  const grade = await getLLM().json({ system: GRADE_SYSTEM, prompt, schema: GradeSchema, temperature: 0, maxTokens: 2000, signal });
  const percent = scoreFromRubric(grade, keyPoints.length);
  return {
    percent,
    quality: qualityFromPercent(percent),
    positive: grade.positive,
    negative: grade.negative,
    suggestion: grade.suggestion,
    key_points: grade.key_points,
    misconceptions: grade.misconceptions,
    references: chunks.map((c, i) => sourceRef(c, i + 1)),
  };
}
