import { z } from 'zod';
import { config } from '../config.js';
import { OpenAICompatibleProvider } from './openai.js';
import { AntigravityProvider } from './antigravity.js';
import { parseJsonLoose } from './json.js';

/**
 * Provider-agnostic LLM interface used by every feature:
 *
 *   chat({ system, messages, tier, temperature, maxTokens, signal })   -> { text, usage }
 *   stream({ ...same })                                                -> async iterable of text deltas
 *   json({ system, prompt, schema, tier, ... })                        -> schema-validated object
 *
 * `tier` picks the model: 'smart' for generation and grading, 'fast' for cheap helpers
 * (query rewriting, explanations).
 */
export class LLMUnavailableError extends Error {
  constructor() {
    super(
      'No LLM provider is configured. Set GROQ_API_KEY (or another provider key) in backend/.env, ' +
      'point LLM_PROVIDER at a local server (ollama, lmstudio), or install the Antigravity CLI (LLM_PROVIDER=antigravity).',
    );
    this.status = 503;
  }
}

class Llm {
  constructor(provider) {
    this.provider = provider;
    this.name = provider.name;
    this.slow = Boolean(provider.slow);
  }

  modelFor(tier) {
    return tier === 'fast' ? config.llm.fastModel : config.llm.model;
  }

  chat({ tier = 'smart', ...opts }) {
    return this.provider.chat({ ...opts, model: this.modelFor(tier) });
  }

  stream({ tier = 'smart', ...opts }) {
    return this.provider.stream({ ...opts, model: this.modelFor(tier) });
  }

  /**
   * Structured output. The JSON Schema (derived from the zod schema) is sent through the
   * provider's native mechanism when it has one (agy --json-schema, json_schema response
   * format) and is always included in the prompt. Output is validated with zod; on a
   * validation failure the model gets one repair attempt with the exact errors.
   */
  async json({ system, prompt, schema, tier = 'smart', temperature = 0.3, maxTokens = 4000, signal }) {
    const jsonSchema = z.toJSONSchema(schema, { io: 'input' });
    const schemaText = JSON.stringify(jsonSchema);
    const instructions = `${system}\n\nRespond with a single JSON object that matches this JSON Schema. No prose, no markdown fences.\n${schemaText}`;
    const messages = [{ role: 'user', content: prompt }];
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.chat({ tier, system: instructions, messages, temperature, maxTokens, signal, jsonSchema });
      const candidate = res.structured ?? parseJsonLoose(res.text);
      const parsed = candidate === undefined ? null : schema.safeParse(candidate);
      if (parsed?.success) return parsed.data;
      lastError = parsed ? z.prettifyError(parsed.error) : 'Response was not valid JSON.';
      messages.push(
        { role: 'assistant', content: res.text?.slice(0, 12000) ?? '' },
        { role: 'user', content: `That response was invalid:\n${lastError}\nReturn the corrected JSON object only.` },
      );
    }
    throw new Error(`LLM returned invalid structured output: ${lastError}`);
  }
}

let llm;
export function getLLM() {
  if (!llm) {
    const { provider } = config.llm;
    if (provider === 'none') throw new LLMUnavailableError();
    llm = new Llm(provider === 'antigravity' ? new AntigravityProvider(config) : new OpenAICompatibleProvider(config));
  }
  return llm;
}

export function setLLM(provider) {
  llm = provider ? new Llm(provider) : undefined;
}
