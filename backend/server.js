import express from 'express';
import cors from 'cors';
import { config, publicConfig } from './src/config.js';
import { errorHandler } from './src/http/stream.js';
import generateRoute from './routes/generate.js';
import gradeRoute from './routes/grade.js';
import notebooksRoute from './routes/notebooks.js';
import systemRoute from './routes/system.js';
import { getEmbedder } from './src/retrieval/embeddings.js';
import { getReranker } from './src/retrieval/reranker.js';

const app = express();

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || config.corsOrigins.includes(origin) || origin.endsWith('.vercel.app')) return callback(null, true);
    return callback(Object.assign(new Error('Not allowed by CORS'), { status: 403 }));
  },
  methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.use(express.json({ limit: '1mb' }));

const api = express.Router();
api.use(systemRoute);
api.use(generateRoute);
api.use(notebooksRoute);
api.use('/grade', gradeRoute);

// Mounted twice: "/api/*" locally, and "/*" when a platform strips the /api prefix (Vercel services).
app.use('/api', api);
app.use('/', api);
app.use(errorHandler);

if (!process.env.VERCEL) {
  app.listen(config.port, () => {
    const c = publicConfig();
    console.log(`ReLian API on http://localhost:${config.port}`);
    console.log(`  LLM:        ${c.llm.provider}${c.llm.provider !== 'none' ? ` (${c.llm.model} / fast: ${c.llm.fastModel})` : ' - set a provider in backend/.env'}`);
    console.log(`  Embeddings: ${c.embeddings.provider} ${c.embeddings.model}`);
    console.log(`  Reranker:   ${c.reranker.provider}${c.reranker.model ? ` ${c.reranker.model}` : ''}`);
    console.log(`  Database:   ${c.database}${c.database === 'pglite' ? ` (${config.db.pgliteDir})` : ''}`);
    // Load local models in the background so the first question doesn't pay for it.
    warmModels().catch((err) => console.warn(`[warmup] ${err.message}`));
  });
}

async function warmModels() {
  const started = performance.now();
  await getEmbedder().embed(['warm up'], 'query');
  await getReranker()?.score('warm up', ['warm up']);
  console.log(`  Models ready in ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

export default app;
