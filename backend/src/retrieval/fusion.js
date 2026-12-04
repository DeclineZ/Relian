import { cosine } from '../util/vec.js';

/**
 * Reciprocal Rank Fusion (Cormack et al., 2009): score(d) = Σ_r 1 / (k + rank_r(d)).
 * Uses only ranks, so BM25 scores and cosine similarities never need calibrating
 * against each other. k = 60 is the value from the paper.
 *
 * @param {Record<string, {id: string}[]>} rankings named ranked lists
 * @returns {{ id: string, score: number, ranks: Record<string, number> }[]}
 */
export function reciprocalRankFusion(rankings, k = 60) {
  const fused = new Map();
  for (const [name, list] of Object.entries(rankings)) {
    list.forEach((item, i) => {
      const entry = fused.get(item.id) ?? { id: item.id, score: 0, ranks: {} };
      entry.score += 1 / (k + i + 1);
      entry.ranks[name] = i + 1;
      fused.set(item.id, entry);
    });
  }
  return [...fused.values()].sort((a, b) => b.score - a.score);
}

/**
 * Maximal Marginal Relevance: greedily pick items that are relevant but not redundant
 * with what is already picked, so the LLM context covers more distinct evidence.
 *
 * @param {{ relevance: number, embedding: number[] }[]} items sorted or unsorted
 * @param {number} k how many to keep
 * @param {number} lambda 1 = pure relevance, 0 = pure diversity
 */
export function mmr(items, k, lambda = 0.75) {
  if (items.length <= 1) return items.slice(0, k);
  const rel = items.map((i) => i.relevance);
  const lo = Math.min(...rel);
  const span = Math.max(...rel) - lo || 1;
  const norm = (x) => (x - lo) / span;
  const pool = [...items];
  const picked = [];
  while (picked.length < k && pool.length) {
    let best = 0;
    let bestScore = -Infinity;
    pool.forEach((item, idx) => {
      const redundancy = picked.length ? Math.max(...picked.map((p) => cosine(p.embedding, item.embedding))) : 0;
      const score = lambda * norm(item.relevance) - (1 - lambda) * redundancy;
      if (score > bestScore) {
        bestScore = score;
        best = idx;
      }
    });
    picked.push(pool.splice(best, 1)[0]);
  }
  return picked;
}
