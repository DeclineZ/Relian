import { z } from 'zod';
import { config } from '../config.js';
import { loadTransformers } from './embeddings.js';

/**
 * Second-stage rerankers. First-stage retrieval (bi-encoder + BM25) is cheap but scores
 * query and passage independently; a cross-encoder reads them together and is much
 * better at deciding which of ~20 candidates actually answers the question.
 *
 *   local - multilingual cross-encoder via transformers.js (default: BAAI bge-reranker-v2-m3,
 *           int8 ONNX, ~570 MB download, runs on CPU; covers Thai and English)
 *   llm   - ask the configured LLM to grade relevance (no model download, slower)
 *   none  - keep the fused first-stage order
 *
 * Scores are probabilities in [0, 1] so a relevance floor can trigger abstention.
 */

// mmarco-mMiniLMv2 is smaller (~130 MB) but its ONNX export scored real chunks almost
// uniformly in our eval (it made hybrid retrieval worse), so it is not the default.
const MODEL_OPTIONS = {
  'cross-encoder/mmarco-mMiniLMv2-L12-H384-v1': { dtype: 'fp32', model_file_name: 'model_quint8_avx2' },
  'onnx-community/bge-reranker-v2-m3-ONNX': { dtype: 'q8' },
  'Xenova/bge-reranker-base': { dtype: 'q8' },
  'jinaai/jina-reranker-v2-base-multilingual': { dtype: 'q8' },
};

const sigmoid = (x) => 1 / (1 + Math.exp(-x));

class CrossEncoderReranker {
  constructor({ model, dtype, modelFile, batchSize }) {
    this.name = `cross-encoder:${model}`;
    this.model = model;
    this.options = {
      ...(MODEL_OPTIONS[model] ?? { dtype: 'q8' }),
      ...(dtype ? { dtype } : {}),
      ...(modelFile ? { model_file_name: modelFile } : {}),
    };
    this.batchSize = batchSize;
    this.loaded = null;
  }

  load() {
    this.loaded ??= (async () => {
      const { AutoTokenizer, AutoModelForSequenceClassification } = await loadTransformers();
      const tokenizer = await AutoTokenizer.from_pretrained(this.model);
      let model;
      try {
        model = await AutoModelForSequenceClassification.from_pretrained(this.model, this.options);
      } catch (err) {
        if (!this.options.model_file_name) throw err;
        // Quantized AVX2 weights need a CPU that supports them; fall back to full precision.
        console.warn(`[reranker] ${this.options.model_file_name} failed (${err.message}); falling back to fp32 weights`);
        model = await AutoModelForSequenceClassification.from_pretrained(this.model, { dtype: 'fp32' });
      }
      return { tokenizer, model };
    })().catch((err) => {
      this.loaded = null;
      throw err;
    });
    return this.loaded;
  }

  async score(query, passages) {
    const { tokenizer, model } = await this.load();
    const scores = [];
    for (let i = 0; i < passages.length; i += this.batchSize) {
      const batch = passages.slice(i, i + this.batchSize);
      const inputs = tokenizer(new Array(batch.length).fill(query), {
        text_pair: batch,
        padding: true,
        truncation: true,
        max_length: 512,
      });
      const { logits } = await model(inputs);
      for (const row of logits.tolist()) scores.push(sigmoid(row[0]));
    }
    return scores;
  }
}

const LlmScores = z.object({
  scores: z.array(z.object({ id: z.coerce.number().int(), score: z.coerce.number().min(0).max(10) })),
});

class LlmReranker {
  name = 'llm';

  async score(query, passages) {
    const { getLLM } = await import('../llm/index.js');
    const listing = passages.map((p, i) => `<passage id="${i}">\n${p.slice(0, 1500)}\n</passage>`).join('\n');
    const { scores } = await getLLM().json({
      tier: 'fast',
      system: 'You are a search relevance judge. Score how well each passage answers the query from 0 (irrelevant) to 10 (directly and completely answers it). Judge only the passage content.',
      prompt: `Query: ${query}\n\n${listing}\n\nReturn a score for every passage id.`,
      schema: LlmScores,
      maxTokens: 800,
    });
    const byId = new Map(scores.map((s) => [s.id, s.score / 10]));
    return passages.map((_, i) => byId.get(i) ?? 0);
  }
}

let reranker;
/** @returns {{ name: string, score: (q: string, passages: string[]) => Promise<number[]> } | null} */
export function getReranker() {
  if (reranker === undefined) {
    const c = config.reranker;
    if (c.provider === 'none' || c.provider === 'off') reranker = null;
    else if (c.provider === 'llm') reranker = new LlmReranker();
    else reranker = new CrossEncoderReranker(c);
  }
  return reranker;
}

export function setReranker(r) {
  reranker = r;
}
