import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleChunks, buildUnits, semanticChunk, windowDistances } from '../src/ingest/chunker.js';
import { HashEmbedder } from './helpers/fakes.js';

const opts = { minTokens: 20, maxTokens: 60, breakpointPercentile: 90 };

test('buildUnits records page and heading for every unit', () => {
  const units = buildUnits(['Chapter 1 Water\nWater evaporates from the sea when the sun heats it every day.', 'Clouds form when vapour cools high in the sky above us.'], { maxTokens: 60 });
  assert.equal(units[0].isHeading, true);
  assert.equal(units[1].heading, 'Chapter 1 Water');
  assert.equal(units.at(-1).page, 2);
  assert.equal(units.at(-1).heading, 'Chapter 1 Water', 'heading carries across pages');
});

test('windowDistances is zero for identical neighbours', () => {
  const d = windowDistances([[1, 0], [1, 0], [0, 1]], 0);
  assert.equal(d[0], 0);
  assert.ok(Math.abs(d[1] - 1) < 1e-9);
});

test('assembleChunks cuts at topic drift and respects maxTokens', () => {
  const unit = (text, page) => ({ text, page, heading: null, isHeading: false, tokens: 10 });
  const units = [unit('a', 1), unit('b', 1), unit('c', 1), unit('d', 2), unit('e', 2), unit('f', 2)];
  // Big drift between unit 2 and 3 only.
  const chunks = assembleChunks(units, [0.01, 0.02, 0.9, 0.01, 0.02], opts);
  assert.equal(chunks.length, 2);
  assert.deepEqual([chunks[0].pageStart, chunks[0].pageEnd, chunks[1].pageStart], [1, 1, 2]);
  for (const c of chunks) assert.ok(c.tokenCount <= opts.maxTokens);
});

test('assembleChunks starts a new chunk at a heading and never ends a chunk on one', () => {
  const units = [
    { text: 'Intro', page: 1, heading: 'Intro', isHeading: true, tokens: 2 },
    ...Array.from({ length: 3 }, (_, i) => ({ text: `body ${i}`, page: 1, heading: 'Intro', isHeading: false, tokens: 8 })),
    { text: 'Part 2', page: 2, heading: 'Part 2', isHeading: true, tokens: 2 },
    ...Array.from({ length: 3 }, (_, i) => ({ text: `more ${i}`, page: 2, heading: 'Part 2', isHeading: false, tokens: 8 })),
  ];
  const chunks = assembleChunks(units, new Array(units.length - 1).fill(0), opts);
  assert.equal(chunks.length, 2);
  assert.match(chunks[1].content, /^Part 2\n/);
  assert.equal(chunks[1].heading, 'Part 2');
});

test('semanticChunk splits two unrelated topics', async () => {
  // The hash embedder only sees shared words, so each topic repeats its own vocabulary.
  const embedder = new HashEmbedder(256);
  const water = 'Ocean water evaporates into water vapour. Water vapour cools into cloud water droplets. Cloud water falls as rain water. Rain water flows into ocean water again.';
  const rocks = 'Igneous rock forms from cooling magma rock. Granite rock cools slowly from magma. Basalt rock cools quickly from lava magma. Rock layers of magma rock harden.';
  const chunks = await semanticChunk([water, rocks], {
    embed: (t) => embedder.embed(t),
    minTokens: 10,
    maxTokens: 80,
    breakpointPercentile: 80,
  });
  assert.equal(chunks.length, 2);
  assert.deepEqual(chunks.map((c) => [c.pageStart, c.pageEnd]), [[1, 1], [2, 2]]);
  assert.ok(chunks.every((c) => !(/water/i.test(c.content) && /magma/i.test(c.content))), 'no chunk mixes topics');
});

test('a short tail cut off by maxTokens returns to its own section, not the next one', () => {
  const body = (text, page, heading) => ({ text, page, heading, isHeading: false, tokens: 20 });
  const units = [
    { text: 'Chapter 3', page: 2, heading: 'Chapter 3', isHeading: true, tokens: 2 },
    body('c3 a', 2, 'Chapter 3'), body('c3 b', 2, 'Chapter 3'), body('c3 tail', 2, 'Chapter 3'),
    { text: 'Chapter 4', page: 3, heading: 'Chapter 4', isHeading: true, tokens: 2 },
    body('c4 a', 3, 'Chapter 4'), body('c4 b', 3, 'Chapter 4'),
  ];
  const chunks = assembleChunks(units, new Array(units.length - 1).fill(0), { minTokens: 30, maxTokens: 50, breakpointPercentile: 90 });
  const c4 = chunks.find((c) => c.content.includes('Chapter 4'));
  assert.match(c4.content, /^Chapter 4/);
  assert.ok(chunks.some((c) => c.content.includes('c3 tail') && c.heading === 'Chapter 3'));
});
