#!/usr/bin/env node
/** Download and load the local embedding + reranker models once, so the first upload isn't slow. */
import { config } from '../src/config.js';
import { getEmbedder } from '../src/retrieval/embeddings.js';
import { getReranker } from '../src/retrieval/reranker.js';

const time = async (label, fn) => {
  const t = performance.now();
  const out = await fn();
  console.log(`${label}: ${Math.round(performance.now() - t)} ms`);
  return out;
};

console.log(`Model cache: ${config.embeddings.cacheDir}`);
const embedder = getEmbedder();
const [vector] = await time(`Embedding model ${embedder.id}`, () => embedder.embed(['ReLian warm-up'], 'query'));
console.log(`  ${vector.length} dimensions`);
const reranker = getReranker();
if (reranker) {
  const [score] = await time(`Reranker ${reranker.name}`, () => reranker.score('what is rain?', ['Rain is liquid water falling from clouds.']));
  console.log(`  sample relevance ${score.toFixed(3)}`);
} else {
  console.log('Reranker disabled (RERANKER=none)');
}
console.log('Ready.');
