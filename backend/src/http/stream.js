/**
 * Newline-delimited JSON streaming. Long operations (ingest + generation, chat) send
 * progress and token events as they happen; the client reads them with fetch + a stream
 * reader. Works behind proxies and on serverless platforms that support streamed responses.
 */
export function openNdjson(req, res) {
  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  return {
    signal: controller.signal,
    send(event) {
      if (!res.writableEnded && !controller.signal.aborted) res.write(`${JSON.stringify(event)}\n`);
    },
    fail(err) {
      console.error(`[${req.method} ${req.path}]`, err);
      this.send({ type: 'error', error: publicMessage(err), status: err.status ?? 500 });
      this.end();
    },
    end() {
      if (!res.writableEnded) res.end();
    },
  };
}

export function publicMessage(err) {
  if (err?.name === 'AbortError') return 'Request cancelled';
  return err?.message ?? 'Unexpected error';
}

/** Express 5 handles rejected promises; this maps them to JSON with a sensible status. */
export function errorHandler(err, req, res, _next) {
  const status = err.status ?? err.statusCode ?? (err.name === 'ZodError' ? 400 : 500);
  if (status >= 500) console.error(`[${req.method} ${req.path}]`, err);
  if (res.headersSent) return res.end();
  res.status(status).json({ error: publicMessage(err) });
}
