import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countTokens, detectLanguage, normalizeText, splitSentences, stripRepeatedLines, tokenize } from '../src/ingest/text.js';

test('normalizeText repairs common extraction damage', () => {
  assert.equal(normalizeText('na\u200Bme\u0000'), 'name');
  assert.equal(normalizeText('น\u0E4D\u0E32'), 'น\u0E33'); // NIKHAHIT + SARA AA -> SARA AM
  assert.equal(normalizeText('evapo-\nration'), 'evaporation');
  assert.equal(normalizeText('a  \t b\n\n\n\nc'), 'a b\n\nc');
});

test('detectLanguage separates Thai and English', () => {
  assert.equal(detectLanguage('The water cycle moves water around Earth.').code, 'en');
  assert.equal(detectLanguage('หินอัคนีเกิดจากการเย็นตัวของแมกมา').code, 'th');
  assert.equal(detectLanguage('').code, 'und');
});

test('tokenize segments Thai without spaces and drops stopwords', () => {
  const terms = tokenize('หินอัคนีเกิดจากการเย็นตัวของแมกมา');
  assert.ok(terms.includes('หินอัคนี'), 'compound kept as one ICU word');
  assert.ok(terms.includes('เย็น'));
  assert.ok(!terms.includes('ของ'), 'Thai stopword removed');
  assert.ok(!terms.includes('จาก'), 'Thai stopword removed');
});

test('tokenize folds English plurals and case, keeps numbers', () => {
  assert.deepEqual(tokenize('The Clouds and 3 rivers'), ['cloud', '3', 'river']);
  assert.deepEqual(tokenize('studies glasses glass boxes bus'), ['study', 'glass', 'glass', 'box', 'bus']);
});

test('countTokens counts word-like segments', () => {
  assert.equal(countTokens('one two, three.'), 3);
});

test('splitSentences tags headings and joins Thai lines without spaces', () => {
  const units = splitSentences('Chapter 2 Evaporation\nWater heats up. It rises as vapour.\n\nบทที่ 1 หิน\nหินอัคนีเกิดจาก\nแมกมา');
  assert.deepEqual(units.filter((u) => u.heading).map((u) => u.text), ['Chapter 2 Evaporation', 'บทที่ 1 หิน']);
  assert.ok(units.some((u) => u.text === 'หินอัคนีเกิดจากแมกมา'));
  assert.ok(units.some((u) => u.text === 'Water heats up.'));
});

test('stripRepeatedLines removes running headers and page numbers', () => {
  const topics = ['evaporation', 'condensation', 'precipitation', 'collection'];
  const pages = topics.map((t, i) => `Earth Science Notes\nThis page explains ${t}.\nIt has its own body text about ${t}.\nPage ${i + 1}`);
  const out = stripRepeatedLines(pages);
  for (const p of out) {
    assert.ok(!p.includes('Earth Science Notes'));
    assert.match(p, /This page explains/);
    assert.doesNotMatch(p, /^Page \d/m);
  }
});
