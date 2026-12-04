import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLexicon, joinSaraAm, mapThaiPua, repairMissingMarks, unigramScore } from '../src/ingest/thai.js';

test('mapThaiPua maps legacy Private Use Area glyphs', () => {
  assert.equal(mapThaiPua('ท\uF701\uF70A'), 'ทิ่');
});

test('joinSaraAm handles a tone mark between NIKHAHIT and SARA AA', () => {
  assert.equal(joinSaraAm('น\u0E4D\u0E49\u0E32'), 'น\u0E49\u0E33'); // น้ำ
});

// Tiny SentencePiece-style vocabulary: (piece, log-prob).
const lexicon = buildLexicon([
  ['▁ที่', -3], ['ที่', -3.5], ['เปลี่ยน', -6], ['น้ำ', -5], ['น่', -7], ['ชั้น', -6], ['ซึ่ง', -4],
  ['ที', -9], ['ทั้', -12], ['เป', -10], ['ลี', -10], ['ยน', -10], ['hello', -1],
]);

test('buildLexicon keeps only Thai pieces', () => {
  assert.ok(lexicon.scores.has('ที่'));
  assert.ok(!lexicon.scores.has('hello'));
});

test('unigramScore prefers known words', () => {
  assert.ok(unigramScore('ที่', lexicon) > unigramScore('ที้', lexicon));
});

test('repairMissingMarks restores the most probable tone mark', () => {
  assert.equal(repairMissingMarks('ที\u0000', lexicon), 'ที่');
  assert.equal(repairMissingMarks('เปลี\u0000ยน', lexicon), 'เปลี่ยน');
  assert.equal(repairMissingMarks('ชั\u0000น', lexicon), 'ชั้น');
  // Stray spaces around the missing glyph are removed.
  assert.equal(repairMissingMarks('ซึ\u0000 ง', lexicon), 'ซึ่ง');
  // SARA AM split by the extractor (NIKHAHIT, missing tone, SARA AA), as in น้ำ. The
  // vocabulary is NFKC (tone before NIKHAHIT), so this only works if candidates are normalised.
  assert.equal(joinSaraAm(repairMissingMarks('นํ\u0000า', lexicon)), 'น้ำ');
});

test('repairMissingMarks works without a lexicon (ICU fallback) and leaves non-Thai NULs out', () => {
  const out = repairMissingMarks('ที\u0000 abc\u0000', null);
  assert.ok(!out.includes('\u0000'));
  assert.ok(out.startsWith('ที'));
});
