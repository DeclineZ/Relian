import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateNext, formatInterval, isDue, previewIntervals } from './sm2.js';

const DAY = 86400000;
const fresh = { repetition: 0, interval: 0, efactor: 2.5 };

test('successful reviews follow the SM-2 schedule: 1 day, 6 days, then interval x EF', () => {
  let card = { ...fresh };
  const intervals = [];
  for (let i = 0; i < 4; i++) {
    card = { ...card, ...calculateNext(card, 4, 0) };
    intervals.push(card.interval);
  }
  assert.deepEqual(intervals, [1, 6, 15, 38]); // EF stays 2.5 at quality 4
  assert.equal(card.efactor, 2.5);
});

test('a lapse resets repetitions but keeps the lowered ease', () => {
  const learned = { repetition: 3, interval: 15, efactor: 2.5 };
  const next = calculateNext(learned, 1, 0);
  assert.equal(next.repetition, 0);
  assert.equal(next.interval, 1);
  assert.ok(next.efactor < 2.5);
});

test('ease never drops below 1.3', () => {
  let card = { ...fresh };
  for (let i = 0; i < 20; i++) card = { ...card, ...calculateNext(card, 0, 0) };
  assert.equal(card.efactor, 1.3);
});

test('nextReview is now + interval days', () => {
  const next = calculateNext({ ...fresh, repetition: 1, interval: 1 }, 5, 1000);
  assert.equal(next.nextReview, 1000 + 6 * DAY);
});

test('previewIntervals shows what each button would schedule', () => {
  assert.deepEqual(previewIntervals({ repetition: 2, interval: 6, efactor: 2.5 }), { again: 1, hard: 14, good: 15, easy: 16 });
});

test('isDue accepts numbers, ISO strings and missing dates', () => {
  assert.equal(isDue({ nextReview: Date.now() - 1 }), true);
  assert.equal(isDue({ nextReview: new Date(Date.now() + DAY).toISOString() }), false);
  assert.equal(isDue({}), true);
  assert.equal(formatInterval(45), '2mo');
});
