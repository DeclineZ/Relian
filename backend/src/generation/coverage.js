import { dot, normalize } from '../util/vec.js';

/**
 * Coverage-aware context selection for whole-document generation.
 *
 * A long PDF does not fit in one prompt, and taking the first N pages biases decks toward
 * the introduction. Instead, chunk embeddings are clustered into topics with spherical
 * k-means, and chunks closest to each topic centroid are taken round-robin across topics
 * until the token budget is spent. The model therefore sees every major topic, using
 * each topic's most representative passages.
 */

/** Small deterministic PRNG so the same document always yields the same selection. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Spherical k-means (cosine) with k-means++ seeding on unit vectors. */
export function kmeans(vectors, k, { iterations = 25, seed = 42 } = {}) {
  const rand = mulberry32(seed);
  const n = vectors.length;
  k = Math.min(k, n);
  const centroids = [vectors[Math.floor(rand() * n)]];
  while (centroids.length < k) {
    const d = vectors.map((v) => Math.max(0, 1 - Math.max(...centroids.map((c) => dot(v, c)))) ** 2);
    const total = d.reduce((a, b) => a + b, 0);
    if (total === 0) break;
    let r = rand() * total;
    let idx = 0;
    while ((r -= d[idx]) > 0 && idx < n - 1) idx++;
    centroids.push(vectors[idx]);
  }
  let assignment = new Array(n).fill(0);
  for (let iter = 0; iter < iterations; iter++) {
    const next = vectors.map((v) => {
      let best = 0;
      let bestSim = -Infinity;
      centroids.forEach((c, j) => {
        const s = dot(v, c);
        if (s > bestSim) {
          bestSim = s;
          best = j;
        }
      });
      return best;
    });
    const changed = next.some((a, i) => a !== assignment[i]);
    assignment = next;
    centroids.forEach((_, j) => {
      const members = vectors.filter((__, i) => assignment[i] === j);
      if (!members.length) return;
      const sum = new Array(members[0].length).fill(0);
      for (const m of members) for (let d = 0; d < m.length; d++) sum[d] += m[d];
      centroids[j] = normalize(sum);
    });
    if (!changed && iter > 0) break;
  }
  return { assignment, centroids };
}

/**
 * @param {{ embedding: number[], tokenCount?: number, content: string, documentId: string, chunkIndex: number }[]} chunks
 * @param {number} budgetTokens
 */
export function selectRepresentative(chunks, budgetTokens) {
  const tokens = (c) => c.tokenCount ?? Math.ceil(c.content.length / 4);
  const order = (a, b) => (a.documentId === b.documentId ? a.chunkIndex - b.chunkIndex : a.documentId < b.documentId ? -1 : 1);
  const total = chunks.reduce((s, c) => s + tokens(c), 0);
  if (total <= budgetTokens || chunks.length <= 3) return { chunks: [...chunks].sort(order), clusters: 1 };

  const k = Math.max(2, Math.min(10, Math.round(Math.sqrt(chunks.length))));
  const { assignment, centroids } = kmeans(chunks.map((c) => c.embedding), k);
  const clusters = centroids
    .map((centroid, j) => chunks
      .filter((_, i) => assignment[i] === j)
      .sort((a, b) => dot(b.embedding, centroid) - dot(a.embedding, centroid)))
    .filter((members) => members.length)
    .sort((a, b) => b.length - a.length);

  const picked = [];
  let used = 0;
  for (let round = 0; clusters.some((m) => m.length > round); round++) {
    for (const members of clusters) {
      const c = members[round];
      if (!c) continue;
      if (used + tokens(c) > budgetTokens) continue;
      picked.push(c);
      used += tokens(c);
    }
    if (used >= budgetTokens * 0.95) break;
  }
  return { chunks: picked.sort(order), clusters: clusters.length };
}
