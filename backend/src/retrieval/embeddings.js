import { config } from '../config.js';
import { normalize } from '../util/vec.js';

/**
 * Embedding providers.
 *   local  - transformers.js (ONNX Runtime) on CPU; models download once into MODEL_CACHE_DIR.
 *   openai - any OpenAI-compatible /embeddings endpoint (OpenAI, Ollama, LM Studio, vLLM...).
 *
 * Asymmetric models need different prefixes for queries and passages; using the wrong
 * one (or none) measurably hurts retrieval, so known model families are profiled here.
 */
const PROFILES = [
  { match: /e5/i, query: 'query: ', passage: 'passage: ' },
  { match: /bge-m3/i, query: '', passage: '' },
  { match: /bge|gte/i, query: 'Represent this sentence for searching relevant passages: ', passage: '' },
  { match: /qwen3-embedding/i, query: 'Instruct: Given a question, retrieve passages that answer it\nQuery: ', passage: '', pooling: 'last_token' },
  { match: /embeddinggemma/i, query: 'task: search result | query: ', passage: 'title: none | text: ' },
  { match: /nomic/i, query: 'search_query: ', passage: 'search_document: ' },
];
const KNOWN_DIMS = {
  'Xenova/multilingual-e5-small': 384,
  'Xenova/multilingual-e5-base': 768,
  'Xenova/multilingual-e5-large': 1024,
  'Xenova/bge-m3': 1024,
  'onnx-community/Qwen3-Embedding-0.6B-ONNX': 1024,
  'onnx-community/embeddinggemma-300m-ONNX': 768,
  'text-embedding-3-small': 1536,
  'text-embedding-3-large': 3072,
};

const profileFor = (model) => PROFILES.find((p) => p.match.test(model)) ?? { query: '', passage: '' };

let transformersModule;
export async function loadTransformers() {
  if (!transformersModule) {
    transformersModule = await import('@huggingface/transformers');
    transformersModule.env.cacheDir = config.embeddings.cacheDir;
    transformersModule.env.allowLocalModels = true;
  }
  return transformersModule;
}

class LocalEmbedder {
  constructor({ model, dtype, batchSize }) {
    this.model = model;
    this.dtype = dtype;
    this.batchSize = batchSize;
    this.id = `local:${model}`;
    this.profile = profileFor(model);
    this.pipe = null;
    this.dims = KNOWN_DIMS[model] ?? 0;
  }

  load() {
    this.pipe ??= (async () => {
      const { pipeline } = await loadTransformers();
      return pipeline('feature-extraction', this.model, { dtype: this.dtype });
    })().catch((err) => {
      this.pipe = null;
      throw new Error(`Could not load embedding model ${this.model}: ${err.message}`);
    });
    return this.pipe;
  }

  async dimensions() {
    if (!this.dims) this.dims = (await this.embed(['dimension probe'], 'query'))[0].length;
    return this.dims;
  }

  /** @param {'query'|'passage'} kind */
  async embed(texts, kind = 'passage', onBatch) {
    const extractor = await this.load();
    const prefix = this.profile[kind] ?? '';
    const out = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize).map((t) => prefix + t);
      const tensor = await extractor(batch, { pooling: this.profile.pooling ?? 'mean', normalize: true });
      out.push(...tensor.tolist());
      onBatch?.(Math.min(i + this.batchSize, texts.length), texts.length);
    }
    return out;
  }
}

class ApiEmbedder {
  constructor({ model, baseURL, apiKey, dimensions, batchSize }) {
    this.model = model;
    this.baseURL = baseURL.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.requestedDims = dimensions || undefined;
    this.batchSize = Math.max(batchSize, 32);
    this.id = `api:${model}${dimensions ? `:${dimensions}` : ''}`;
    this.profile = profileFor(model);
    this.dims = dimensions || KNOWN_DIMS[model] || 0;
  }

  async dimensions() {
    if (!this.dims) this.dims = (await this.embed(['dimension probe'], 'query'))[0].length;
    return this.dims;
  }

  async embed(texts, kind = 'passage', onBatch) {
    const prefix = this.profile[kind] ?? '';
    const out = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const input = texts.slice(i, i + this.batchSize).map((t) => prefix + t);
      const res = await fetch(`${this.baseURL}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify({ model: this.model, input, ...(this.requestedDims ? { dimensions: this.requestedDims } : {}) }),
      });
      if (!res.ok) throw new Error(`Embedding API ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const json = await res.json();
      out.push(...json.data.sort((a, b) => a.index - b.index).map((d) => normalize(d.embedding)));
      onBatch?.(Math.min(i + this.batchSize, texts.length), texts.length);
    }
    return out;
  }
}

let embedder;
export function getEmbedder() {
  if (!embedder) {
    const c = config.embeddings;
    embedder = c.provider === 'local'
      ? new LocalEmbedder(c)
      : new ApiEmbedder(c);
  }
  return embedder;
}

/** Tests inject deterministic embedders. */
export function setEmbedder(e) {
  embedder = e;
}
