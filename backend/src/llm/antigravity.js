import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Semaphore } from '../util/semaphore.js';

/**
 * Antigravity CLI (`agy`) as an LLM backend, so the app can run on the models your
 * Antigravity account already has (Gemini, Claude, ...) with no API key.
 *
 * Each call is one headless `agy` process in print mode:
 *   stdin  <- one stream-json user message
 *   stdout -> NDJSON events: init, step_update (text_delta per agent_response step), result
 * Structured output uses `--json-schema` and is read from `result.structured_output`.
 *
 * agy is an agent, not a bare model endpoint, so calls run in an empty scratch workspace
 * with --sandbox and slash commands disabled, and the prompt tells it not to use tools.
 */

const TOOL_FREE_PREAMBLE =
  'You are being used as a text-generation backend for the ReLian study app. Reply in a single message. ' +
  'Do not use any tools: do not run commands, browse, search, or read or write files. Everything you need is below.';

export function buildAgyPrompt(system, messages) {
  const parts = [TOOL_FREE_PREAMBLE];
  if (system) parts.push(`<instructions>\n${system}\n</instructions>`);
  const history = messages.slice(0, -1);
  if (history.length) {
    parts.push(`<conversation>\n${history.map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`).join('\n')}\n</conversation>`);
  }
  const last = messages.at(-1);
  if (last) parts.push(last.content);
  return parts.join('\n\n');
}

/** Parse agy stream-json stdout lines into a running state. Exported for tests. */
export function applyAgyEvent(state, line, onDelta) {
  if (!line.startsWith('{')) return state;
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return state;
  }
  if (event.event === 'init') {
    state.conversationId = event.conversation_id ?? state.conversationId;
  } else if (event.event === 'step_update') {
    const step = event.step_update ?? {};
    if (step.step_type === 'agent_response' && step.text_delta) {
      state.text += step.text_delta;
      onDelta?.(step.text_delta);
    } else if (step.step_type === 'tool') {
      state.toolCalls += 1;
    }
  } else if (event.event === 'result') {
    const r = event.result ?? {};
    state.done = true;
    state.status = r.status;
    state.response = r.response;
    state.structured = r.structured_output;
    state.usage = r.usage;
    state.error = r.error;
    state.conversationId = r.conversation_id ?? state.conversationId;
  }
  return state;
}

export class AntigravityProvider {
  constructor(config) {
    this.name = 'antigravity';
    this.slow = true;
    this.bin = config.agy.bin;
    this.sandbox = config.agy.sandbox;
    this.cleanup = config.agy.cleanup;
    this.timeoutMs = config.llm.timeoutMs;
    this.limit = new Semaphore(config.agy.concurrency);
    this.workdir = path.join(os.tmpdir(), 'relian-agy-workspace');
    fs.mkdirSync(this.workdir, { recursive: true });
  }

  run({ model, system, messages, jsonSchema, signal, onDelta }) {
    return this.limit.run(() => new Promise((resolve, reject) => {
      const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands'];
      if (model) args.push('--model', model);
      if (this.sandbox) args.push('--sandbox');
      let schemaFile;
      if (jsonSchema) {
        schemaFile = path.join(this.workdir, `schema-${randomUUID()}.json`);
        fs.writeFileSync(schemaFile, JSON.stringify(jsonSchema));
        args.push('--json-schema', schemaFile);
      }

      const child = spawn(this.bin, args, { cwd: this.workdir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const state = { text: '', toolCalls: 0, done: false };
      let stdoutBuf = '';
      let stderr = '';
      let settled = false;

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (schemaFile) fs.rm(schemaFile, { force: true }, () => {});
        if (this.cleanup && state.conversationId) this.forget(state.conversationId);
        err ? reject(err) : resolve(value);
      };
      const kill = () => {
        if (child.exitCode === null) child.kill();
      };
      const onAbort = () => {
        kill();
        finish(Object.assign(new Error('Request cancelled'), { name: 'AbortError' }));
      };
      const timer = setTimeout(() => {
        kill();
        finish(Object.assign(new Error(`agy timed out after ${this.timeoutMs / 1000}s`), { status: 504 }));
      }, this.timeoutMs);
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk;
        let nl;
        while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
          applyAgyEvent(state, stdoutBuf.slice(0, nl).trim(), onDelta);
          stdoutBuf = stdoutBuf.slice(nl + 1);
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-4000);
      });
      child.on('error', (err) => {
        finish(new Error(err.code === 'ENOENT'
          ? `Antigravity CLI "${this.bin}" was not found. Install it or set AGY_BIN to its full path.`
          : `Failed to start agy: ${err.message}`));
      });
      child.on('close', (code) => {
        if (stdoutBuf.trim()) applyAgyEvent(state, stdoutBuf.trim(), onDelta);
        if (state.status === 'SUCCESS') {
          finish(null, {
            text: (state.response ?? state.text).trim(),
            structured: state.structured,
            usage: state.usage,
          });
        } else {
          const detail = state.error?.message ?? state.error ?? stderr.trim().split('\n').slice(-3).join(' ');
          finish(new Error(`agy failed (exit ${code}${state.status ? `, ${state.status}` : ''}): ${detail || 'no output'}`));
        }
      });

      const message = { event: 'user', message: { content: buildAgyPrompt(system, messages) } };
      child.stdin.end(`${JSON.stringify(message)}\n`);
    }));
  }

  /** Delete the conversation agy saved for this call, keeping the user's history clean. */
  forget(conversationId) {
    const child = spawn(this.bin, ['conversations', 'clean', '--yes', conversationId], {
      cwd: this.workdir, windowsHide: true, stdio: 'ignore',
    });
    child.on('error', () => {});
    child.unref();
  }

  async chat({ model, system, messages, signal, jsonSchema }) {
    return this.run({ model, system, messages, signal, jsonSchema });
  }

  async *stream({ model, system, messages, signal }) {
    const queue = [];
    let wake;
    let finished = false;
    let failure;
    const promise = this.run({
      model, system, messages, signal,
      onDelta: (d) => {
        queue.push(d);
        wake?.();
      },
    }).then(
      () => { finished = true; wake?.(); },
      (err) => { failure = err; finished = true; wake?.(); },
    );
    while (true) {
      if (queue.length) {
        yield queue.shift();
        continue;
      }
      if (finished) break;
      await new Promise((r) => { wake = r; });
      wake = null;
    }
    await promise;
    if (failure) throw failure;
  }
}
