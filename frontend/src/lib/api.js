// Backend base URL. Web builds use VITE_API_URL when set (e.g. a tunnel to a self-hosted
// backend), otherwise the same origin ("/api", proxied by Vite in dev).
const isCapacitor = typeof window !== 'undefined' && window?.Capacitor?.isNativePlatform?.();
export const API_BASE = isCapacitor
  ? import.meta.env.VITE_API_URL || 'https://relian-api.thiramet.com'
  : import.meta.env.VITE_API_URL || '';

export const apiUrl = (path) => `${API_BASE}/api${path}`;

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function errorFrom(res) {
  let message = `Request failed (${res.status})`;
  try {
    const body = await res.json();
    message = body.error || body.msg || message;
  } catch {
    // non-JSON error body
  }
  if (res.status === 429) message = 'Too many requests. Please wait a moment and try again.';
  return new ApiError(message, res.status);
}

export async function apiJson(path, { method = 'GET', body, signal } = {}) {
  const res = await fetch(apiUrl(path), {
    method,
    signal,
    headers: body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw await errorFrom(res);
  return res.status === 204 ? null : res.json();
}

/**
 * POST and consume a newline-delimited JSON stream, calling onEvent for each event.
 * Resolves when the stream ends; rejects on HTTP errors or an {type:"error"} event.
 */
export async function streamNdjson(path, { body, signal, onEvent }) {
  const res = await fetch(apiUrl(path), {
    method: 'POST',
    signal,
    headers: body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
    body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw await errorFrom(res);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let failure = null;
  const handle = (line) => {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === 'error') failure = new ApiError(event.error, event.status);
    else onEvent(event);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      handle(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
  }
  handle(buffer);
  if (failure) throw failure;
}

export const documentFileUrl = (documentId, page) =>
  `${apiUrl(`/documents/${documentId}/file`)}${page ? `#page=${page}` : ''}`;
