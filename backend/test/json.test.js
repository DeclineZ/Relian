import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJsonLoose } from '../src/llm/json.js';

test('parseJsonLoose handles fences, think blocks and surrounding prose', () => {
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonLoose('```json\n{"a":[1,2]}\n```'), { a: [1, 2] });
  assert.deepEqual(parseJsonLoose('<think>{"no":1}</think>Here you go: {"a":"}"} hope it helps'), { a: '}' });
  assert.deepEqual(parseJsonLoose('Result: [1, {"b": 2}] done'), [1, { b: 2 }]);
  assert.equal(parseJsonLoose('no json here'), undefined);
  assert.equal(parseJsonLoose(null), undefined);
});
