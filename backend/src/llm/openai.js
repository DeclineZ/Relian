/**
 * One adapter for every OpenAI-compatible Chat Completions API: Groq, OpenAI, OpenRouter,
 * Gemini's compatibility endpoint, Ollama, LM Studio, vLLM. Uses fetch directly, so no
 * vendor SDKs are needed.
 */
const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class OpenAICompatibleProvider {
  constructor(config) {
    const c = config.llm;
    this.name = c.provider;
    this.baseURL = (c.baseURL ?? '').replace(/\/$/, '');
    this.apiKey = c.apiKey;
    this.jsonMode = c.jsonMode;
    this.maxTokensField = c.maxTokensField;
    this.reasoningEffort = c.reasoningEffort;
    this.timeoutMs = c.timeoutMs;
    this.slow = false;
    if (!this.baseURL) throw new Error(`LLM_BASE_URL is required for provider "${c.provider}"`);
    if (['groq', 'openai', 'openrouter', 'gemini'].includes(c.provider) && !this.apiKey) {
      throw Object.assign(new Error(`An API key is required for LLM provider "${c.provider}"`), { status: 503 });
    }
  }

  body({ model, system, messages, temperature, maxTokens, jsonSchema, stream }) {
    const body = {
      model,
      messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages],
      stream,
      [this.maxTokensField]: maxTokens,
    };
    if (temperature !== undefined) body.temperature = temperature;
    // gpt-oss and o-series reasoning models accept an effort knob; others reject it.
    if (/gpt-oss|^o\d|reason/i.test(model)) body.reasoning_effort = this.reasoningEffort ?? 'medium';
    if (jsonSchema && this.jsonMode === 'json_object') body.response_format = { type: 'json_object' };
    if (jsonSchema && this.jsonMode === 'json_schema') {
      body.response_format = { type: 'json_schema', json_schema: { name: 'response', schema: jsonSchema } };
    }
    if (stream && this.name !== 'ollama') body.stream_options = { include_usage: true };
    return body;
  }

  async request(body, signal) {
    let dropFormat = false;
    for (let attempt = 0; ; attempt++) {
      const payload = dropFormat ? { ...body, response_format: undefined } : body;
      const timeout = AbortSignal.timeout(this.timeoutMs);
      const res = await fetch(`${this.baseURL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (res.ok) return res;
      const detail = (await res.text()).slice(0, 600);
      // Some servers/models reject response_format; retry once without it (the prompt still asks for JSON).
      if (res.status === 400 && body.response_format && !dropFormat && /response_format|json/i.test(detail)) {
        dropFormat = true;
        continue;
      }
      if (RETRYABLE.has(res.status) && attempt < 3) {
        const retryAfter = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 1000 * 2 ** attempt);
        continue;
      }
      const err = new Error(`${this.name} API error ${res.status}: ${detail}`);
      err.status = res.status === 429 ? 429 : 502;
      throw err;
    }
  }

  async chat({ model, system, messages, temperature, maxTokens = 2000, signal, jsonSchema }) {
    const res = await this.request(this.body({ model, system, messages, temperature, maxTokens, jsonSchema, stream: false }), signal);
    const json = await res.json();
    const text = json.choices?.[0]?.message?.content ?? '';
    return { text: text.replace(/<think>[\s\S]*?<\/think>/g, '').trim(), usage: json.usage };
  }

  async *stream({ model, system, messages, temperature, maxTokens = 2000, signal }) {
    const res = await this.request(this.body({ model, system, messages, temperature, maxTokens, stream: true }), signal);
    const decoder = new TextDecoder();
    let buffer = '';
    let inThink = false;
    for await (const bytes of res.body) {
      buffer += decoder.decode(bytes, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        let event;
        try {
          event = JSON.parse(data);
        } catch {
          continue;
        }
        let delta = event.choices?.[0]?.delta?.content;
        if (!delta) continue;
        // Hide <think> blocks from local reasoning models (qwen3, deepseek-r1).
        if (delta.includes('<think>')) inThink = true;
        if (inThink) {
          const end = delta.indexOf('</think>');
          if (end === -1) continue;
          inThink = false;
          delta = delta.slice(end + 8);
          if (!delta) continue;
        }
        yield delta;
      }
    }
  }
}
