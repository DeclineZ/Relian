import express from 'express';
import { config, publicConfig } from '../src/config.js';

const router = express.Router();

/** Which providers are active, so the UI can show "Answers by <model>" and setup hints. */
router.get('/health', (req, res) => {
  res.json({
    ok: true,
    ...publicConfig(),
    llmConfigured: config.llm.provider !== 'none',
    maxUploadMb: config.maxUploadMb,
  });
});

export default router;
