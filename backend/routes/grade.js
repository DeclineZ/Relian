import express from 'express';
import { z } from 'zod';
import { customRateLimiter } from '../middleware/limiter.js';
import { gradeAnswer } from '../src/generation/grade.js';
import { isValidId } from '../src/http/upload.js';

const router = express.Router();
const gradeLimiter = customRateLimiter(60, 60 * 1000);

const GradeBody = z.object({
  question: z.string().max(1000),
  answer: z.string().max(2000),
  studentAnswer: z.string().trim().min(1).max(3000),
  key_points: z.array(z.string().max(300)).max(10).optional(),
  notebookId: z.string().refine(isValidId).optional(),
  chunkIds: z.array(z.string().uuid()).max(10).optional(),
});

router.post('/', gradeLimiter, async (req, res) => {
  const body = GradeBody.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: 'invalid_input', msg: 'Invalid or oversized input parameters.' });
  const { question, answer, studentAnswer, key_points: keyPoints = [], notebookId, chunkIds = [] } = body.data;
  res.json(await gradeAnswer({ question, answer, keyPoints, studentAnswer, notebookId, chunkIds }));
});

export default router;
