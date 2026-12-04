import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mmr, reciprocalRankFusion } from '../src/retrieval/fusion.js';

test('RRF rewards items ranked well by both retrievers', () => {
  const fused = reciprocalRankFusion({
    vector: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    bm25: [{ id: 'b' }, { id: 'd' }, { id: 'a' }],
  });
  assert.equal(fused[0].id, 'b'); // ranks 2 + 1 beats a (1 + 3)
  assert.equal(fused[1].id, 'a');
  assert.deepEqual(fused[0].ranks, { vector: 2, bm25: 1 });
  assert.deepEqual(fused.find((f) => f.id === 'd').ranks, { bm25: 2 });
  assert.ok(Math.abs(fused[0].score - (1 / 62 + 1 / 61)) < 1e-12);
});

test('MMR skips near-duplicates in favour of new evidence', () => {
  const items = [
    { id: 'a', relevance: 1.0, embedding: [1, 0] },
    { id: 'a2', relevance: 0.95, embedding: [1, 0] }, // duplicate of a
    { id: 'b', relevance: 0.8, embedding: [0, 1] },
  ];
  assert.deepEqual(mmr(items, 2, 0.5).map((i) => i.id), ['a', 'b']);
  assert.deepEqual(mmr(items, 2, 1).map((i) => i.id), ['a', 'a2'], 'lambda=1 is pure relevance');
});

test('broad, whole-document questions are routed to the overview strategy', async () => {
  const { isBroadQuestion } = await import('../src/retrieval/intent.js');
  for (const q of ['Summarize the key ideas of this material', 'What are the most important terms and what do they mean?', 'Which ideas are students most likely to confuse?', 'สรุปเนื้อหาให้หน่อย', 'บทนี้เกี่ยวกับอะไร']) {
    assert.equal(isBroadQuestion(q), true, q);
  }
  for (const q of ['What is an aquifer?', 'How do hailstones grow?', 'หินอ่อนเกิดมาจากหินอะไร']) {
    assert.equal(isBroadQuestion(q), false, q);
  }
});
