import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

/**
 * Repair Thai text damaged by PDF extraction.
 *
 * Thai fonts draw a tone mark that sits above an upper vowel (ที่, เปลี่ยน, น้ำ, ชั้น) with a
 * separate "high" glyph variant. Many PDF producers (Chrome/Edge print, Word exports with
 * subset fonts) give those variants no Unicode mapping, so extractors emit U+0000, or
 * Private Use Area code points (U+F700-U+F71A) for older fonts. Left alone, every ที่ in the
 * document becomes "ที\0" and both BM25 and embeddings degrade badly.
 *
 * PUA variants map 1:1 to standard code points. For U+0000 the mark is unknown, so each
 * candidate (่ ้ ๊ ๋ ์) is scored with a unigram language model: Viterbi segmentation over
 * the SentencePiece vocabulary (with log-probabilities) that ships with the multilingual
 * embedding model. The most probable spelling wins. Without that vocabulary, ICU's
 * dictionary segmenter is used as a weaker fallback (fewest segments wins).
 */

const PUA = {
  0xF700: 0x0E10, 0xF701: 0x0E34, 0xF702: 0x0E35, 0xF703: 0x0E36, 0xF704: 0x0E37,
  0xF705: 0x0E48, 0xF706: 0x0E49, 0xF707: 0x0E4A, 0xF708: 0x0E4B, 0xF709: 0x0E4C,
  0xF70A: 0x0E48, 0xF70B: 0x0E49, 0xF70C: 0x0E4A, 0xF70D: 0x0E4B, 0xF70E: 0x0E4C,
  0xF70F: 0x0E0D, 0xF710: 0x0E31, 0xF711: 0x0E4D, 0xF712: 0x0E47, 0xF713: 0x0E48,
  0xF714: 0x0E49, 0xF715: 0x0E4A, 0xF716: 0x0E4B, 0xF717: 0x0E4C, 0xF718: 0x0E38,
  0xF719: 0x0E39, 0xF71A: 0x0E3A,
};

const TONES = ['่', '้', '๊', '๋'];
const TONES_AND_THANTHAKHAT = [...TONES, '์'];
const UPPER_VOWELS = /[ัิ-ื็]/;
const THAI_CHAR = /[฀-๿]/;
const WINDOW = 14;

export function mapThaiPua(text) {
  return text.replace(/[-]/g, (ch) => String.fromCodePoint(PUA[ch.codePointAt(0)] ?? 0));
}

/** SARA AM split into NIKHAHIT + SARA AA (optionally with a tone mark between) -> SARA AM. */
export function joinSaraAm(text) {
  return text
    .replace(/ํ([่-๋])า/g, '$1ำ')
    .replace(/ํา/g, 'ำ');
}

// --- unigram language model -------------------------------------------------

let lexiconPromise;

/** Thai pieces + log-probs from a cached SentencePiece (Unigram) tokenizer, or null. */
export function loadThaiLexicon() {
  lexiconPromise ??= (async () => {
    const candidates = [
      config.embeddings.provider === 'local' ? config.embeddings.model : null,
      'Xenova/multilingual-e5-small',
      'Xenova/multilingual-e5-base',
      'Xenova/bge-m3',
    ].filter(Boolean);
    for (const model of candidates) {
      const file = path.join(config.embeddings.cacheDir, model, 'tokenizer.json');
      if (!fs.existsSync(file)) continue;
      try {
        const json = JSON.parse(await fs.promises.readFile(file, 'utf8'));
        if (json.model?.type !== 'Unigram') continue;
        return buildLexicon(json.model.vocab);
      } catch {
        // try the next model
      }
    }
    return null;
  })();
  return lexiconPromise;
}

export function buildLexicon(vocab) {
  const scores = new Map();
  let maxLen = 1;
  for (const [piece, score] of vocab) {
    const p = piece.replace(/^▁/, '').normalize('NFKC');
    if (!p || !/^[฀-๿]+$/.test(p)) continue;
    if (!scores.has(p) || scores.get(p) < score) scores.set(p, score);
    maxLen = Math.max(maxLen, p.length);
  }
  return scores.size ? { scores, maxLen } : null;
}

const UNKNOWN_CHAR = -25;

/** Log-probability of the best segmentation of `s` under the unigram model. */
export function unigramScore(s, { scores, maxLen }) {
  const best = new Array(s.length + 1).fill(-Infinity);
  best[0] = 0;
  for (let i = 0; i < s.length; i++) {
    if (best[i] === -Infinity) continue;
    for (let len = 1; len <= Math.min(maxLen, s.length - i); len++) {
      const sc = scores.get(s.slice(i, i + len)) ?? (len === 1 ? UNKNOWN_CHAR : undefined);
      if (sc !== undefined && best[i] + sc > best[i + len]) best[i + len] = best[i] + sc;
    }
  }
  return best[s.length];
}

const segmenter = new Intl.Segmenter('th', { granularity: 'word' });
const icuScore = (s) => -[...segmenter.segment(s)].length;

/** Replace each U+0000 inside Thai text with the most probable missing mark. */
export function repairMissingMarks(text, lexicon) {
  if (!text.includes('\u0000')) return text;
  // Extractors sometimes add a space before or after the missing glyph ("ซึ\0 ง", "ริ \0ว").
  let out = text
    .replace(/\u0000[ \t]+(?=[฀-๿])/g, '\u0000')
    .replace(/([฀-๿])[ \t]+\u0000/g, '$1\u0000');
  // SentencePiece vocabularies are NFKC-normalised: SARA AM is stored as NIKHAHIT + SARA AA,
  // with the tone mark first (น้ำ -> น + ้ + ํ + า). Candidates must be scored in that form.
  const score = lexicon ? (s) => unigramScore(s.normalize('NFKC'), lexicon) : icuScore;

  for (let i = out.indexOf('\u0000'); i !== -1; i = out.indexOf('\u0000', i + 1)) {
    const prev = out[i - 1] ?? '';
    const next = out[i + 1] ?? '';
    if (!THAI_CHAR.test(prev)) continue;
    const options = prev === 'ํ' && next === 'า'
      ? TONES
      : UPPER_VOWELS.test(prev) ? TONES_AND_THANTHAKHAT : null;
    if (!options) continue;

    let start = i;
    while (start > 0 && i - start < WINDOW && THAI_CHAR.test(out[start - 1])) start--;
    let end = i + 1;
    while (end < out.length && end - i < WINDOW && /[฀-๿\u0000]/.test(out[end])) end++;
    const left = out.slice(start, i);
    const right = out.slice(i + 1, end).replace(/\u0000/g, '่');

    let bestMark = options[0];
    let bestScore = -Infinity;
    for (const mark of options) {
      const s = score(joinSaraAm(left + mark + right));
      if (s > bestScore) {
        bestScore = s;
        bestMark = mark;
      }
    }
    out = out.slice(0, i) + bestMark + out.slice(i + 1);
  }
  return out.replace(/\u0000/g, '');
}

/** Full Thai repair for a page of extracted text. */
export async function repairThaiExtraction(text) {
  let out = mapThaiPua(text);
  if (out.includes('\u0000') && /[฀-๿]\u0000/.test(out)) {
    out = repairMissingMarks(out, await loadThaiLexicon());
  }
  return joinSaraAm(out.replace(/\u0000/g, ''));
}
