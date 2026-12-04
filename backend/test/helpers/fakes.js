import { termFrequencies } from '../../src/ingest/text.js';
import { normalize } from '../../src/util/vec.js';

/**
 * Deterministic stand-in for the neural embedder: hashed bag of words. Texts that share
 * terms are close, which is enough to exercise chunking and retrieval without downloading
 * a model.
 */
export class HashEmbedder {
  constructor(dims = 64) {
    this.id = `test/hash-${dims}`;
    this.dims = dims;
  }

  async dimensions() {
    return this.dims;
  }

  vector(text) {
    const v = new Array(this.dims).fill(0);
    for (const [term, tf] of termFrequencies(text)) {
      let h = 2166136261;
      for (const ch of term) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
      v[(h >>> 0) % this.dims] += tf;
    }
    return v.some(Boolean) ? normalize(v) : v.map((_, i) => (i === 0 ? 1 : 0));
  }

  async embed(texts, _kind, onBatch) {
    onBatch?.(texts.length, texts.length);
    return texts.map((t) => this.vector(t));
  }
}

/** Reranker that scores by query-term overlap. */
export const overlapReranker = {
  name: 'test-overlap',
  async score(query, passages) {
    const q = new Set(termFrequencies(query).keys());
    return passages.map((p) => {
      const terms = [...termFrequencies(p).keys()];
      return terms.filter((t) => q.has(t)).length / Math.max(1, q.size);
    });
  },
};
