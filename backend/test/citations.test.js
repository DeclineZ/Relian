import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citationsFor, formatSources, normalizeCitations, resolveSourceIds } from '../src/retrieval/citations.js';

const chunks = [1, 2, 3].map((n) => ({
  id: `c${n}`,
  documentId: 'd1',
  filename: 'notes.pdf',
  pageStart: n,
  pageEnd: n === 3 ? 4 : n,
  heading: n === 1 ? 'Intro' : null,
  content: `Passage ${n}`,
}));

test('formatSources numbers sources and labels pages', () => {
  const text = formatSources(chunks);
  assert.match(text, /<source id="S1" from="\\"notes.pdf\\", p. 1, section: Intro">/);
  assert.match(text, /id="S3" from="\\"notes.pdf\\", pp. 3-4"/);
});

test('normalizeCitations unifies marker styles and drops invented sources', () => {
  const { text, used } = normalizeCitations('Rain falls [S1, S3]. Clouds form 【S2】 . Fake [S9]. Grouped (S1; s2).', 3);
  assert.equal(text, 'Rain falls [S1][S3]. Clouds form [S2]. Fake. Grouped [S1][S2].');
  assert.deepEqual(used, [1, 2, 3]);
});

test('normalizeCitations merges comma-separated markers', () => {
  assert.equal(normalizeCitations('Sun and gravity [S1], [S3], [S2].', 3).text, 'Sun and gravity [S1][S3][S2].');
});

test('normalizeCitations leaves ordinary brackets alone', () => {
  const { text, used } = normalizeCitations('See figure (2) and [note].', 3);
  assert.equal(text, 'See figure (2) and [note].');
  assert.deepEqual(used, []);
});

test('resolveSourceIds maps model ids to chunk references', () => {
  const refs = resolveSourceIds(['S2', '3', 'S2', 'S7', 'x'], chunks);
  assert.deepEqual(refs.map((r) => [r.n, r.chunkId, r.page, r.pageEnd]), [[2, 'c2', 2, 2], [3, 'c3', 3, 4]]);
  assert.equal(citationsFor([1], chunks)[0].heading, 'Intro');
});
