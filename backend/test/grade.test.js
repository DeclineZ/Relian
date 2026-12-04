import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qualityFromPercent, scoreFromRubric } from '../src/generation/grade.js';

const kp = (...statuses) => statuses.map((status, i) => ({ point: `p${i}`, status, evidence: '' }));

test('score is computed from the rubric, not the model guess', () => {
  assert.equal(scoreFromRubric({ key_points: kp('covered', 'covered', 'missing', 'missing'), holistic_score: 95 }, 4), 50);
  assert.equal(scoreFromRubric({ key_points: kp('covered', 'partial'), holistic_score: 10 }, 2), 75);
});

test('misconceptions cost points and the score stays in range', () => {
  assert.equal(scoreFromRubric({ key_points: kp('covered', 'covered'), misconceptions: ['x'], holistic_score: 0 }, 2), 90);
  assert.equal(scoreFromRubric({ key_points: kp('missing'), misconceptions: ['x', 'y'], holistic_score: 0 }, 1), 0);
});

test('extra judged points beyond the rubric are ignored', () => {
  assert.equal(scoreFromRubric({ key_points: kp('covered', 'covered', 'covered'), holistic_score: 0 }, 2), 100);
});

test('without key points the holistic score is used', () => {
  assert.equal(scoreFromRubric({ key_points: [], holistic_score: 67.4 }, 0), 67);
});

test('percent maps onto SM-2 quality', () => {
  assert.deepEqual([95, 80, 60, 45, 25, 5].map(qualityFromPercent), [5, 4, 3, 2, 1, 0]);
});
