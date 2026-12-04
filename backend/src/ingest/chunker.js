import { countTokens, splitSentences } from './text.js';
import { cosine, mean, percentile } from '../util/vec.js';

/**
 * Semantic chunking.
 *
 * 1. Pages are split into sentence units (each remembers its page and section heading).
 * 2. Every unit is embedded; a sliding window (unit ± `buffer`) is averaged to smooth noise.
 * 3. The cosine distance between consecutive windows measures topic drift. Distances above
 *    the Nth percentile of the document's own distribution become candidate breakpoints, so
 *    the threshold adapts to each document instead of being a magic constant.
 * 4. Chunks are cut at breakpoints and headings once they reach `minTokens`, and always
 *    before exceeding `maxTokens` (the embedding model's useful context).
 *
 * Every chunk keeps page_start/page_end, which is what lets answers cite source pages.
 */

const MIN_UNIT_TOKENS = 8;

/** Turn pages into embedding-sized sentence units with page + heading provenance. */
export function buildUnits(pages, { maxTokens }) {
  const units = [];
  let heading = null;
  pages.forEach((pageText, i) => {
    const page = i + 1;
    let pending = null;
    const push = (u) => {
      if (u.tokens > maxTokens) {
        // A single run-on "sentence" (tables, Thai without spaces): window it by words.
        const words = u.text.split(/(\s+)/);
        let acc = '';
        for (const w of words) {
          if (countTokens(acc + w) > maxTokens * 0.8 && acc.trim()) {
            units.push({ ...u, text: acc.trim(), tokens: countTokens(acc) });
            acc = '';
          }
          acc += w;
        }
        if (acc.trim()) units.push({ ...u, text: acc.trim(), tokens: countTokens(acc) });
        return;
      }
      units.push(u);
    };
    for (const s of splitSentences(pageText)) {
      if (s.heading) {
        if (pending) { push(pending); pending = null; }
        heading = s.text;
        units.push({ text: s.text, page, heading, isHeading: true, tokens: countTokens(s.text) });
        continue;
      }
      const tokens = countTokens(s.text);
      if (pending) {
        pending.text += ` ${s.text}`;
        pending.tokens += tokens;
      } else {
        pending = { text: s.text, page, heading, isHeading: false, tokens };
      }
      if (pending.tokens >= MIN_UNIT_TOKENS || s.paragraphEnd) {
        pending.paragraphEnd = Boolean(s.paragraphEnd);
        push(pending);
        pending = null;
      }
    }
    if (pending) push(pending);
  });
  return units.filter((u) => u.tokens > 0);
}

/** Cosine distance between neighbouring windows; distances[i] sits between unit i and i+1. */
export function windowDistances(embeddings, buffer = 1) {
  const windows = embeddings.map((_, i) =>
    mean(embeddings.slice(Math.max(0, i - buffer), Math.min(embeddings.length, i + buffer + 1))));
  const distances = [];
  for (let i = 0; i < windows.length - 1; i++) distances.push(1 - cosine(windows[i], windows[i + 1]));
  return distances;
}

export function assembleChunks(units, distances, { minTokens, maxTokens, breakpointPercentile }) {
  const threshold = distances.length ? percentile(distances, breakpointPercentile) : Infinity;
  const chunks = [];
  let current = [];
  let tokens = 0;

  const build = (body) => ({
    units: body,
    content: body
      .map((u, i) => (i > 0 && (body[i - 1].paragraphEnd || body[i - 1].isHeading || u.isHeading) ? `\n${u.text}` : u.text))
      .join(' ')
      .replace(/ \n/g, '\n')
      .trim(),
    heading: body.find((u) => u.heading)?.heading ?? null,
    pageStart: Math.min(...body.map((u) => u.page)),
    pageEnd: Math.max(...body.map((u) => u.page)),
    tokenCount: body.reduce((s, u) => s + u.tokens, 0),
  });

  const close = ({ force = false } = {}) => {
    if (!current.length) return;
    // A heading at the very end of a chunk belongs to the next chunk.
    const carry = [];
    while (!force && current.length > 1 && current.at(-1).isHeading) carry.unshift(current.pop());
    const chunk = build(current);
    if (chunk.content) chunks.push(chunk);
    current = carry;
    tokens = carry.reduce((s, u) => s + u.tokens, 0);
  };

  // A short tail of the previous section (cut off by maxTokens) goes back to that section
  // rather than being glued onto the start of the next one.
  const mergeBack = () => {
    const prev = chunks.at(-1);
    if (!prev || current.some((u) => u.isHeading) || prev.tokenCount + tokens > maxTokens * 1.25) return false;
    chunks[chunks.length - 1] = build([...prev.units, ...current]);
    current = [];
    tokens = 0;
    return true;
  };

  units.forEach((unit, i) => {
    // A heading starts a new chunk when the current one is substantial (or is a leftover tail).
    if (unit.isHeading && tokens > 0 && (tokens >= minTokens || mergeBack())) close();
    if (tokens + unit.tokens > maxTokens && tokens > 0) close();
    current.push(unit);
    tokens += unit.tokens;
    const next = units[i + 1];
    if (!next) return;
    const drift = distances[i] ?? 0;
    if (drift >= threshold && tokens >= minTokens && !unit.isHeading) close();
  });
  close({ force: true });

  // Fold a small trailing fragment into its predecessor instead of indexing a stub.
  for (let i = chunks.length - 1; i > 0; i--) {
    const c = chunks[i];
    const prev = chunks[i - 1];
    if (c.tokenCount < minTokens / 2 && prev.tokenCount + c.tokenCount <= maxTokens * 1.25) {
      chunks.splice(i - 1, 2, build([...prev.units, ...c.units]));
    }
  }
  return chunks.map(({ units: _units, ...c }, index) => ({ ...c, index }));
}

/**
 * @param {string[]} pages cleaned page texts (index 0 = page 1)
 * @param {{ embed: (texts: string[]) => Promise<number[][]>, minTokens: number, maxTokens: number,
 *           breakpointPercentile: number, onProgress?: (p: object) => void }} opts
 */
export async function semanticChunk(pages, { embed, minTokens, maxTokens, breakpointPercentile, onProgress }) {
  const units = buildUnits(pages, { maxTokens });
  if (!units.length) return [];
  onProgress?.({ stage: 'chunk', units: units.length });
  const embeddings = units.length > 1 ? await embed(units.map((u) => u.text)) : [];
  const distances = units.length > 1 ? windowDistances(embeddings, 1) : [];
  return assembleChunks(units, distances, { minTokens, maxTokens, breakpointPercentile });
}
