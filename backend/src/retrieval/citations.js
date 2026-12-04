/**
 * Citation plumbing. Retrieved chunks are shown to the model as numbered sources
 * ([S1], [S2], ...) with their file and page range. The model must tag claims with those
 * markers; afterwards markers are parsed, validated against what was actually provided
 * (hallucinated source numbers are dropped) and resolved to {chunk, document, page}.
 */

export const pageLabel = (c) => (c.pageStart === c.pageEnd ? `p. ${c.pageStart}` : `pp. ${c.pageStart}-${c.pageEnd}`);

export function formatSources(chunks) {
  return chunks
    .map((c, i) => {
      const where = [`"${c.filename}"`, pageLabel(c), c.heading ? `section: ${c.heading}` : null].filter(Boolean).join(', ');
      return `<source id="S${i + 1}" from=${JSON.stringify(where)}>\n${c.content.trim()}\n</source>`;
    })
    .join('\n\n');
}

/** Public, serialisable description of a source (no embeddings). */
export function sourceRef(chunk, n) {
  return {
    n,
    chunkId: chunk.id,
    documentId: chunk.documentId,
    filename: chunk.filename,
    page: chunk.pageStart,
    pageEnd: chunk.pageEnd,
    heading: chunk.heading ?? null,
    snippet: chunk.content.slice(0, 280),
  };
}

// [S1], [S1, S3], [S1,S2; S4], [s2], 【S1】, [1] after "S" normalisation, (S3)
const GROUP = /[[【(]\s*(S?\s*\d+(?:\s*[,;、]\s*S?\s*\d+)*)\s*[\]】)]/gi;
const INNER = /S?\s*(\d+)/gi;

/**
 * Normalise every citation group to individual [S#] markers and drop numbers that do
 * not correspond to a provided source.
 * @returns {{ text: string, used: number[] }}
 */
export function normalizeCitations(text, sourceCount) {
  const used = new Set();
  const out = (text ?? '').replace(GROUP, (match, inner) => {
    if (!/S/i.test(match) && !/^\[\d+(\s*,\s*\d+)*\]$/.test(match)) return match;
    const nums = [...inner.matchAll(INNER)].map((m) => Number(m[1])).filter((n) => n >= 1 && n <= sourceCount);
    if (!nums.length) return '';
    nums.forEach((n) => used.add(n));
    return [...new Set(nums)].map((n) => `[S${n}]`).join('');
  });
  const cleaned = out
    .replace(/(\[S\d+\])\s*[,;、]\s*(?=\[S\d+\])/g, '$1') // "[S1], [S3]" -> "[S1][S3]"
    .replace(/[ \t]+([.,;:!?])/g, '$1');
  return { text: cleaned, used: [...used].sort((a, b) => a - b) };
}

/** Resolve model-provided source ids (e.g. ["S2", "3"]) to chunk references. */
export function resolveSourceIds(ids, chunks) {
  const refs = [];
  const seen = new Set();
  for (const raw of ids ?? []) {
    const n = Number(String(raw).replace(/[^\d]/g, ''));
    if (!n || n > chunks.length || seen.has(n)) continue;
    seen.add(n);
    refs.push(sourceRef(chunks[n - 1], n));
  }
  return refs;
}

export function citationsFor(used, chunks) {
  return used.map((n) => sourceRef(chunks[n - 1], n));
}
