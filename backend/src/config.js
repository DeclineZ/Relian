import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const env = (key) => {
  const value = process.env[key];
  return value == null || value.trim() === '' ? undefined : value.trim();
};
const str = (key, fallback) => env(key) ?? fallback;
const num = (key, fallback) => {
  const value = Number(env(key));
  return env(key) !== undefined && Number.isFinite(value) ? value : fallback;
};
const bool = (key, fallback) => {
  const value = env(key);
  return value === undefined ? fallback : /^(1|true|yes|on)$/i.test(value);
};

const isHosted = Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';

/**
 * OpenAI-compatible chat providers. `antigravity` is handled separately because it
 * drives the local `agy` CLI instead of an HTTP API.
 */
export const LLM_PRESETS = {
  groq: {
    baseURL: 'https://api.groq.com/openai/v1',
    keyEnv: 'GROQ_API_KEY',
    model: 'openai/gpt-oss-120b',
    fastModel: 'llama-3.1-8b-instant',
    jsonMode: 'json_object',
  },
  openai: {
    baseURL: 'https://api.openai.com/v1',
    keyEnv: 'OPENAI_API_KEY',
    model: 'gpt-4.1-mini',
    fastModel: 'gpt-4.1-nano',
    jsonMode: 'json_object',
    maxTokensField: 'max_completion_tokens',
  },
  openrouter: {
    baseURL: 'https://openrouter.ai/api/v1',
    keyEnv: 'OPENROUTER_API_KEY',
    model: 'google/gemini-2.5-flash',
    jsonMode: 'json_object',
  },
  gemini: {
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyEnv: 'GEMINI_API_KEY',
    model: 'gemini-2.5-flash',
    fastModel: 'gemini-2.5-flash-lite',
    jsonMode: 'json_object',
  },
  ollama: {
    baseURL: 'http://localhost:11434/v1',
    model: 'qwen3:8b',
    jsonMode: 'json_object',
    local: true,
  },
  lmstudio: {
    baseURL: 'http://localhost:1234/v1',
    model: 'local-model',
    jsonMode: 'json_schema',
    local: true,
  },
  'openai-compatible': {
    baseURL: 'http://localhost:8000/v1',
    model: 'default',
    jsonMode: 'json_object',
  },
};

function hasAgy(bin) {
  try {
    execFileSync(bin, ['--help'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

function resolveProvider() {
  const explicit = env('LLM_PROVIDER')?.toLowerCase();
  if (explicit) return explicit === 'agy' ? 'antigravity' : explicit;
  if (env('GROQ_API_KEY')) return 'groq';
  if (env('OPENAI_API_KEY')) return 'openai';
  if (env('GEMINI_API_KEY')) return 'gemini';
  if (env('OPENROUTER_API_KEY')) return 'openrouter';
  if (!isHosted && hasAgy(str('AGY_BIN', 'agy'))) return 'antigravity';
  return 'none';
}

const provider = resolveProvider();
const preset = LLM_PRESETS[provider] ?? {};

export const config = {
  port: num('PORT', 5001),
  isHosted,
  corsOrigins: [
    'https://relian-93d83.web.app',
    'http://localhost:5173',
    'http://localhost:4173',
    'capacitor://localhost',
    'https://localhost',
    ...(env('CORS_ORIGINS')?.split(',').map((s) => s.trim()) ?? []),
  ],
  rateLimit: bool('RATE_LIMIT', isHosted),
  maxUploadMb: num('MAX_UPLOAD_MB', isHosted ? 4 : 25),

  db: {
    url: env('DATABASE_URL'),
    ssl: bool('DATABASE_SSL', /supabase\.(co|com)/.test(env('DATABASE_URL') ?? '')),
    pgliteDir: str('PGLITE_DIR', process.env.VERCEL ? '/tmp/relian-pglite' : path.join(BACKEND_ROOT, 'data', 'pglite')),
  },

  llm: {
    provider,
    baseURL: str('LLM_BASE_URL', preset.baseURL),
    apiKey: str('LLM_API_KEY', preset.keyEnv ? env(preset.keyEnv) : undefined),
    model: str('LLM_MODEL', provider === 'antigravity' ? 'gemini-4-neon-medium' : preset.model),
    fastModel: str('LLM_FAST_MODEL', provider === 'antigravity' ? 'gemini-4-neon-low' : preset.fastModel ?? str('LLM_MODEL', preset.model)),
    jsonMode: str('LLM_JSON_MODE', preset.jsonMode ?? 'json_object'),
    maxTokensField: preset.maxTokensField ?? 'max_tokens',
    reasoningEffort: env('LLM_REASONING_EFFORT'),
    timeoutMs: num('LLM_TIMEOUT_MS', 180_000),
  },

  agy: {
    bin: str('AGY_BIN', 'agy'),
    concurrency: num('AGY_CONCURRENCY', 3),
    sandbox: bool('AGY_SANDBOX', true),
    cleanup: bool('AGY_CLEANUP_CONVERSATIONS', true),
  },

  embeddings: {
    provider: str('EMBEDDING_PROVIDER', 'local'),
    model: str('EMBEDDING_MODEL', 'Xenova/multilingual-e5-small'),
    dtype: str('EMBEDDING_DTYPE', 'q8'),
    baseURL: str('EMBEDDING_BASE_URL', 'https://api.openai.com/v1'),
    apiKey: str('EMBEDDING_API_KEY', env('OPENAI_API_KEY')),
    dimensions: num('EMBEDDING_DIM', 0),
    batchSize: num('EMBEDDING_BATCH', 16),
    cacheDir: str('MODEL_CACHE_DIR', process.env.VERCEL ? '/tmp/relian-models' : path.join(BACKEND_ROOT, '.cache', 'models')),
  },

  reranker: {
    provider: str('RERANKER', 'local'),
    model: str('RERANKER_MODEL', 'onnx-community/bge-reranker-v2-m3-ONNX'),
    dtype: str('RERANKER_DTYPE', ''),
    modelFile: str('RERANKER_MODEL_FILE', ''),
    batchSize: num('RERANKER_BATCH', 4),
  },

  retrieval: {
    candidates: num('RETRIEVAL_CANDIDATES', 30),
    // Cross-encoding is the slow step on CPU (~150 ms per passage with bge-reranker-v2-m3).
    rerankTopN: num('RERANK_TOP_N', 12),
    contextChunks: num('CONTEXT_CHUNKS', 6),
    rrfK: num('RRF_K', 60),
    mmrLambda: num('MMR_LAMBDA', 0.75),
    // Below this reranker probability the question is treated as off-topic and answered with
    // "not in your sources" without calling the LLM. Kept low on purpose: paraphrased but
    // answerable questions can score ~0.003 with bge-reranker-v2-m3, while off-topic ones score
    // ~0.0001. Anything in between goes to the grounded prompt, which may still decline.
    minRelevance: num('MIN_RELEVANCE', 0.001),
    queryRewrite: str('QUERY_REWRITE', 'auto'),
  },

  chunking: {
    minTokens: num('CHUNK_MIN_TOKENS', 60),
    maxTokens: num('CHUNK_MAX_TOKENS', 240),
    breakpointPercentile: num('CHUNK_BREAKPOINT_PERCENTILE', 90),
  },

  generation: {
    cards: num('DECK_CARDS', 12),
    quiz: num('DECK_QUIZ', 6),
    contextTokens: num('GEN_CONTEXT_TOKENS', 5000),
  },

  images: {
    provider: str('IMAGE_SEARCH', 'wikimedia'),
    googleKey: env('GOOGLE_API_KEY'),
    googleCx: env('GOOGLE_CX'),
  },
};

export function publicConfig() {
  return {
    llm: { provider: config.llm.provider, model: config.llm.model, fastModel: config.llm.fastModel },
    embeddings: { provider: config.embeddings.provider, model: config.embeddings.model },
    reranker: { provider: config.reranker.provider, model: config.reranker.provider === 'local' ? config.reranker.model : undefined },
    database: config.db.url ? 'postgres' : 'pglite',
  };
}
