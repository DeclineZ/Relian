import { z } from 'zod';

export const BLOOM_LEVELS = ['Remembering', 'Understanding', 'Applying', 'Analyzing', 'Evaluating', 'Creating'];

const bloomAliases = {
  remember: 'Remembering', remembering: 'Remembering', knowledge: 'Remembering',
  understand: 'Understanding', understanding: 'Understanding', comprehension: 'Understanding',
  apply: 'Applying', applying: 'Applying', application: 'Applying',
  analyze: 'Analyzing', analyse: 'Analyzing', analyzing: 'Analyzing', analysing: 'Analyzing', analysis: 'Analyzing',
  evaluate: 'Evaluating', evaluating: 'Evaluating', evaluation: 'Evaluating',
  create: 'Creating', creating: 'Creating', synthesis: 'Creating',
};
export const normalizeBloom = (v) => bloomAliases[String(v ?? '').trim().toLowerCase()] ?? 'Understanding';

const Bloom = z.string().describe(`One of: ${BLOOM_LEVELS.join(', ')}`).transform(normalizeBloom);
const SourceIds = z.array(z.string()).describe('Ids of the supporting sources, e.g. ["S2","S5"]').default([]);

export const OverviewSchema = z.object({
  title: z.string().describe('Short deck title that starts with one relevant emoji'),
  description: z.string().describe('One sentence describing the deck'),
  summary_html: z.string().describe('Study summary as an HTML fragment with [S#] citations'),
  mermaid: z.string().describe('Mermaid "graph LR" flowchart of how the key concepts relate').default(''),
});

export const CardsSchema = z.object({
  cards: z.array(z.object({
    question: z.string(),
    answer: z.string(),
    bloom: Bloom,
    sources: SourceIds,
    needs_image: z.boolean().default(false),
    image_keyword: z.string().describe('1-3 English words for an image search, or empty').default(''),
  })),
});

export const QuizSchema = z.object({
  questions: z.array(z.object({
    question: z.string(),
    bloom: Bloom,
    ideal_answer: z.string(),
    key_points: z.array(z.string()).describe('2-5 short rubric items a correct answer must contain'),
    sources: SourceIds,
  })),
});

export const GradeSchema = z.object({
  key_points: z.array(z.object({
    point: z.string(),
    status: z.enum(['covered', 'partial', 'missing']),
    evidence: z.string().describe('Short quote from the student answer that covers the point, or empty').default(''),
  })).default([]),
  misconceptions: z.array(z.string()).describe('Statements in the student answer that contradict the reference').default([]),
  holistic_score: z.coerce.number().min(0).max(100).describe('Overall correctness 0-100'),
  positive: z.array(z.string()).default([]),
  negative: z.array(z.string()).default([]),
  suggestion: z.string().default(''),
});

const GROUNDING = `Work strictly from the numbered <source> blocks. Do not add facts that are not in them.`;

export function overviewPrompt({ language }) {
  return {
    system: `You are an expert educator who turns course material into clear study notes. ${GROUNDING}`,
    instructions: `Produce a deck overview from the sources.
- title: short, starts with one relevant emoji.
- description: one sentence.
- summary_html: a structured study summary as an HTML fragment. Allowed tags only: h1, h2, h3, p, ul, ol, li, strong, em, br. No scripts, styles, links, images or event attributes.
  Use <h1 class="main-title"> once, <h2 class="section-heading"> per section, <ul class="key-points"> with <li class="list-item">, <strong class="important-term"> for key terms and <em class="emphasis-note"> for notes.
  After every factual sentence or bullet put the id of the supporting source in square brackets, e.g. [S2] or [S1][S4].
- mermaid: a Mermaid flowchart starting with "graph LR" that shows how the main concepts relate. Plain ASCII node ids (A, B, C...), every label in double quotes like A["label"], at most 12 nodes, no citations inside the diagram.
Write all text in ${language}.`,
  };
}

const PREF_HINTS = {
  visual: 'cards whose answer benefits from a picture or diagram',
  verbal: 'definition and explanation cards',
  logical: 'cause-and-effect and "why" cards',
  realworld: 'cards built around real-world examples and applications',
};

export function cardsPrompt({ language, count, prefs }) {
  const weights = Object.entries(prefs ?? {})
    .filter(([k, v]) => PREF_HINTS[k] && Number.isFinite(v))
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${Math.round(v * 100)}% ${PREF_HINTS[k]}`);
  return {
    system: `You are an expert educator who writes high-quality spaced-repetition flashcards. ${GROUNDING}`,
    instructions: `Write ${count} flashcards that together cover the most important ideas in the sources.
- Spread them across Bloom's taxonomy: Remembering, Understanding, Applying and Analyzing (at least one of each when the material allows).
- One idea per card. Questions are specific and unambiguous; answers are 1-3 sentences.
- Every answer must be supported by the sources listed in "sources" (e.g. ["S3"]).
- needs_image is true only when a picture genuinely helps; then image_keyword is 1-3 English words for an image search, otherwise "".${weights.length ? `\n- The learner's preferred card styles (weight the mix accordingly): ${weights.join('; ')}.` : ''}
Write questions and answers in ${language}.`,
  };
}

export function quizPrompt({ language, count }) {
  return {
    system: `You are an expert educator who writes open-ended assessment questions with marking rubrics. ${GROUNDING}`,
    instructions: `Write ${count} open-ended questions that need a written answer, climbing Bloom's taxonomy: cover Understanding, Applying, Analyzing, Evaluating and Creating (use Remembering at most once).
For each question give:
- bloom: the level it targets
- ideal_answer: 2-4 sentences, consistent with the sources (Evaluating/Creating answers may combine several sources but must not contradict them)
- key_points: 2-5 short rubric items a correct answer must contain
- sources: ids of the supporting sources
Write everything in ${language}.`,
  };
}

export const CHAT_SYSTEM = `You are ReLian, a study assistant that answers questions about the learner's own documents.
Rules:
1. Use only the information inside <sources>. If the sources do not contain the answer, say so plainly and point to what the sources do cover. Never fill gaps with outside knowledge.
2. Cite every factual statement with the id of its source in square brackets directly after it, e.g. "Most evaporation comes from the oceans [S2]." Use several ids when needed: [S1][S3]. Only cite a source that actually supports the statement.
3. Be clear and concise: short paragraphs or bullet lists, **bold** for key terms.
4. Reply in the same language as the learner's question.`;

export const CONDENSE_SYSTEM = `Rewrite the learner's latest message as one standalone search query for their study documents. Resolve pronouns and references using the conversation. Keep the original language. Output only the query.`;

export const EXPLAIN_SYSTEM = `You are an expert tutor. Explain why the flashcard's answer is correct in at most two short paragraphs, adding the reasoning or context a learner needs to remember it. Do not just restate the answer.
If sources are provided, ground the explanation in them and cite them like [S1]; if they do not cover it, say so briefly. Reply in the same language as the flashcard.`;

export function relatedPrompt({ count }) {
  return {
    system: `You are an expert educator who writes follow-up flashcards that deepen understanding. ${GROUNDING}`,
    instructions: `Starting from the flashcard below, write ${count} new follow-up flashcards that go one or two Bloom's taxonomy levels higher (e.g. from Remembering to Understanding/Applying, from Understanding to Applying/Analyzing). Do not repeat the original card. Each answer is 1-3 sentences supported by the listed sources. Write in the same language as the original card.`,
  };
}

export const GRADE_SYSTEM = `You are a fair, encouraging examiner. Grade the student's answer against the reference answer, the rubric key points and the source excerpts.
- For every rubric key point decide: covered (clearly present, even if worded differently), partial (vaguely or incompletely present) or missing. Quote the student's words as evidence.
- misconceptions: only statements in the student answer that contradict the reference or sources.
- holistic_score: overall correctness 0-100.
- positive / negative: short bullet phrases. suggestion: one concrete tip to improve next time.
Judge meaning, not wording or spelling. Reply in the same language as the question.`;
