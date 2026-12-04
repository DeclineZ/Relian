import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAgyEvent, buildAgyPrompt } from '../src/llm/antigravity.js';

const fresh = () => ({ text: '', toolCalls: 0, done: false, conversationId: null });

test('applyAgyEvent accumulates streamed text and the final result', () => {
  const deltas = [];
  const state = fresh();
  const lines = [
    'Loading...',
    JSON.stringify({ event: 'init', conversation_id: 'conv-1' }),
    JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Hel' } }),
    JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool' } }),
    JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'lo' } }),
    '{not json',
    JSON.stringify({ event: 'result', result: { status: 'success', response: 'Hello', structured_output: { ok: true }, usage: { output_tokens: 2 } } }),
  ];
  for (const line of lines) applyAgyEvent(state, line, (d) => deltas.push(d));
  assert.equal(state.text, 'Hello');
  assert.deepEqual(deltas, ['Hel', 'lo']);
  assert.equal(state.toolCalls, 1);
  assert.equal(state.conversationId, 'conv-1');
  assert.equal(state.done, true);
  assert.deepEqual(state.structured, { ok: true });
});

test('buildAgyPrompt puts instructions, history and the question in order', () => {
  const prompt = buildAgyPrompt('Be brief.', [
    { role: 'user', content: 'What is rain?' },
    { role: 'assistant', content: 'Water falling.' },
    { role: 'user', content: 'Why?' },
  ]);
  assert.match(prompt, /Do not use any tools/);
  assert.ok(prompt.indexOf('<instructions>') < prompt.indexOf('<conversation>'));
  assert.ok(prompt.trimEnd().endsWith('Why?'));
  assert.match(prompt, /<assistant>\nWater falling.\n<\/assistant>/);
});
