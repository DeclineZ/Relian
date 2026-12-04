import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { z } from 'zod';
import { OpenAICompatibleProvider } from '../src/llm/openai.js';
import { getLLM, setLLM } from '../src/llm/index.js';

// A tiny OpenAI-compatible server whose behaviour each test scripts via `next`.
let server;
let baseURL;
const requests = [];
let handlers = [];

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      requests.push({ url: req.url, headers: req.headers, body });
      const handler = handlers.shift();
      if (!handler) {
        res.writeHead(500).end('no handler');
        return;
      }
      handler(body, res);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseURL = `http://127.0.0.1:${server.address().port}/v1`;
});

after(() => server.close());

const provider = (overrides = {}) => new OpenAICompatibleProvider({
  llm: { provider: 'openai-compatible', baseURL, apiKey: 'test-key', jsonMode: 'json_schema', maxTokensField: 'max_tokens', timeoutMs: 5000, ...overrides },
});
const reply = (content) => (_body, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 3 } }));
};

test('chat sends an OpenAI request and strips reasoning blocks', async () => {
  requests.length = 0;
  handlers = [reply('<think>hmm</think> Hello there ')];
  const { text } = await provider().chat({ model: 'm1', system: 'sys', messages: [{ role: 'user', content: 'hi' }], maxTokens: 50, temperature: 0 });
  assert.equal(text, 'Hello there');
  const { url, headers, body } = requests[0];
  assert.equal(url, '/v1/chat/completions');
  assert.equal(headers.authorization, 'Bearer test-key');
  assert.deepEqual(body.messages, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }]);
  assert.equal(body.max_tokens, 50);
  assert.equal(body.stream, false);
});

test('stream parses SSE deltas and hides <think> blocks', async () => {
  handlers = [(_b, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const events = ['<think>plan', ' more</think>Ans', 'wer', ' [S1]'];
    for (const e of events) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: e } }] })}\n\n`);
    res.write(': keep-alive\n\n');
    res.end('data: [DONE]\n\n');
  }];
  let out = '';
  for await (const d of provider().stream({ model: 'm1', messages: [{ role: 'user', content: 'q' }] })) out += d;
  assert.equal(out, 'Answer [S1]');
  assert.equal(requests.at(-1).body.stream, true);
});

test('retries rate limits, honouring Retry-After', async () => {
  const start = Date.now();
  handlers = [
    (_b, res) => res.writeHead(429, { 'Retry-After': '1' }).end('{"error":"slow down"}'),
    reply('ok'),
  ];
  const { text } = await provider().chat({ model: 'm1', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(text, 'ok');
  assert.ok(Date.now() - start >= 900);
});

test('drops response_format when a server rejects it', async () => {
  requests.length = 0;
  handlers = [
    (_b, res) => res.writeHead(400).end('{"error":"response_format json_schema is not supported"}'),
    reply('{"a":1}'),
  ];
  await provider().chat({ model: 'm1', messages: [{ role: 'user', content: 'x' }], jsonSchema: { type: 'object' } });
  assert.equal(requests[0].body.response_format.type, 'json_schema');
  assert.equal(requests[1].body.response_format, undefined);
});

test('non-retryable errors surface with a status', async () => {
  handlers = [(_b, res) => res.writeHead(401).end('{"error":"Invalid API Key"}')];
  await assert.rejects(provider().chat({ model: 'm1', messages: [{ role: 'user', content: 'x' }] }), (err) => err.status === 502 && /401/.test(err.message));
});

test('llm.json validates against the schema and repairs once', async () => {
  setLLM(provider());
  handlers = [reply('```json\n{"cards": [{"q": "only q"}]}\n```'), reply('{"cards": [{"q": "Q1", "a": "A1"}]}')];
  const schema = z.object({ cards: z.array(z.object({ q: z.string(), a: z.string() })) });
  const result = await getLLM().json({ system: 'Make cards', prompt: 'text', schema });
  assert.deepEqual(result, { cards: [{ q: 'Q1', a: 'A1' }] });
  const repair = requests.at(-1).body.messages;
  assert.match(repair.at(-1).content, /invalid/i);
  assert.match(requests.at(-1).body.messages[0].content, /JSON Schema/);
  setLLM(null);
});
