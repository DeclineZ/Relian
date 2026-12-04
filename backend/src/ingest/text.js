/**
 * Language-aware text utilities. Thai has no spaces between words, so word boundaries
 * come from ICU's dictionary-based segmenter (Intl.Segmenter, bundled with Node's full ICU).
 * The same segmenter handles Latin text, so mixed Thai/English documents work.
 */

const wordSegmenter = new Intl.Segmenter('th', { granularity: 'word' });
const sentenceSegmenter = new Intl.Segmenter('th', { granularity: 'sentence' });

const THAI = /[฀-๿]/;
const THAI_G = /[฀-๿]/g;
const LETTER_G = /\p{L}/gu;

/** Undo common PDF text-extraction damage before anything else sees the text. */
export function normalizeText(text) {
  return (text ?? '')
    .normalize('NFC')
    .replace(/[​-‍﻿­]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000E-\u001F]/g, '')
    // pdf.js often emits SARA AM as NIKHAHIT + SARA AA, or as a detached " า".
    .replace(/ํา/g, 'ำ')
    .replace(/ า/g, 'ำ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v ]+/g, ' ')
    // Re-join words hyphenated across line breaks (English).
    .replace(/([A-Za-z])-\n([a-z])/g, '$1$2')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function detectLanguage(text) {
  const sample = (text ?? '').slice(0, 20000);
  const letters = sample.match(LETTER_G)?.length ?? 0;
  if (!letters) return { code: 'und', name: 'the same language as the source text' };
  const thai = sample.match(THAI_G)?.length ?? 0;
  if (thai / letters > 0.3) return { code: 'th', name: 'Thai' };
  if (/^[\p{Script=Latin}\p{P}\p{N}\s]*$/u.test(sample.slice(0, 2000))) return { code: 'en', name: 'English' };
  return { code: 'und', name: 'the same language as the source text' };
}

/** Approximate token count: word-like segments (close to subword counts for Thai and English). */
export function countTokens(text) {
  let n = 0;
  for (const s of wordSegmenter.segment(text)) if (s.isWordLike) n++;
  return n;
}

const TERMINAL = /[.!?。！？:;)"”’]$/;

/**
 * 'strong': explicit chapter/section markers or numbered titles - always a heading.
 * 'weak':   ALL-CAPS short lines - only a heading at a sentence boundary.
 */
function headingStrength(line) {
  const t = line.trim();
  if (t.length < 2 || t.length > 90) return null;
  if (TERMINAL.test(t) && !/^\d+(\.\d+)*\s/.test(t)) return null;
  const short = countTokens(t) <= 14;
  // (JS word boundaries are ASCII-only, so Thai keywords are matched without them.)
  if (short && /^(chapter|section|part|unit|lesson)\s+\S/i.test(t)) return 'strong';
  if (short && /^(บทที่|หน่วยที่|ตอนที่|เรื่องที่|บท)\s*[\d๐-๙]/.test(t)) return 'strong';
  if (short && /^\d+(\.\d+)*\.?\s+\S/.test(t)) return 'strong';
  const latin = t.replace(/[^A-Za-z]/g, '');
  if (latin.length >= 4 && latin === latin.toUpperCase() && countTokens(t) <= 10) return 'weak';
  return null;
}

/**
 * Split page text into sentence-like units, tagging headings. ICU's sentence breaker
 * handles Latin punctuation but does not treat Thai's inter-clause spaces as breaks, so
 * long Thai runs are additionally split on spaces between Thai characters.
 */
export function splitSentences(text, { maxThaiRun = 120 } = {}) {
  const out = [];
  const paragraphs = text.split(/\n{2,}/);
  for (const paragraph of paragraphs) {
    const lines = paragraph.split('\n').map((l) => l.trim()).filter(Boolean);
    let buffer = [];
    const flush = () => {
      if (!buffer.length) return;
      // Thai wraps lines between words without a space, so Thai-to-Thai line joins get none.
      const joined = buffer.reduce((acc, line) =>
        (!acc ? line : THAI.test(acc.at(-1)) && THAI.test(line[0]) ? acc + line : `${acc} ${line}`), '');
      buffer = [];
      for (const seg of sentenceSegmenter.segment(joined)) {
        const sentence = seg.segment.trim();
        if (!sentence) continue;
        if (THAI.test(sentence) && sentence.length > maxThaiRun) {
          for (const part of sentence.split(/(?<=[฀-๿])\s+(?=[฀-๿])/)) {
            if (part.trim()) out.push({ text: part.trim(), heading: false });
          }
        } else {
          out.push({ text: sentence, heading: false });
        }
      }
    };
    for (const line of lines) {
      const strength = headingStrength(line);
      if (strength === 'strong' || (strength === 'weak' && (!buffer.length || TERMINAL.test(buffer.at(-1))))) {
        flush();
        out.push({ text: line, heading: true });
      } else {
        buffer.push(line);
      }
    }
    flush();
    if (out.length) out.at(-1).paragraphEnd = true;
  }
  return out;
}

/**
 * Remove running headers/footers: lines that recur (ignoring digits) at the top or
 * bottom of most pages. They add noise to both embeddings and BM25.
 */
export function stripRepeatedLines(pages) {
  if (pages.length < 4) return pages;
  const key = (line) => line.replace(/\d+/g, '#').trim().toLowerCase();
  const counts = new Map();
  const edges = pages.map((p) => {
    const lines = p.split('\n').filter((l) => l.trim());
    const edge = new Set([...lines.slice(0, 2), ...lines.slice(-2)].map(key).filter((k) => k.length > 0 && k.length < 120));
    for (const k of edge) counts.set(k, (counts.get(k) ?? 0) + 1);
    return edge;
  });
  const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
  const repeated = new Set([...counts].filter(([k, c]) => c >= threshold || /^(page )?#( of #)?$|^- ?# ?-$|^หน้า #$/.test(k) && c >= 3).map(([k]) => k));
  if (!repeated.size) return pages;
  return pages.map((p, i) => {
    const lines = p.split('\n');
    return lines.filter((l) => !(edges[i].has(key(l)) && repeated.has(key(l)))).join('\n');
  });
}

// ---------------------------------------------------------------------------
// Lexical tokenization for BM25
// ---------------------------------------------------------------------------

const EN_STOP = new Set(`a about above after again against all am an and any are as at be because been before being below
between both but by can could did do does doing down during each few for from further had has have having he her here
hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once
only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then
there these they this those through to too under until up very was we were what when where which while who whom why will
with would you your yours yourself yourselves also may might must shall`.split(/\s+/));

// High-frequency Thai function words (particles, conjunctions, classifiers-as-glue).
const TH_STOP = new Set(['และ', 'หรือ', 'ของ', 'ที่', 'ซึ่ง', 'อัน', 'ใน', 'การ', 'ความ', 'เป็น', 'คือ', 'ได้', 'ให้', 'ไป', 'มา',
  'จะ', 'ก็', 'ว่า', 'กับ', 'แก่', 'แต่', 'โดย', 'จาก', 'ถึง', 'นี้', 'นั้น', 'โน้น', 'อยู่', 'มี', 'ไม่', 'ด้วย', 'เพื่อ', 'แล้ว',
  'เมื่อ', 'จึง', 'ยัง', 'ทั้ง', 'อย่าง', 'ๆ', 'นะ', 'ครับ', 'ค่ะ', 'คะ', 'ไหม', 'อะไร', 'ใด', 'บ้าง', 'กัน', 'ต่อ', 'ตาม', 'เช่น',
  'หาก', 'ถ้า', 'ซึ่งเป็น', 'นั่น', 'นี่', 'ทำ', 'ทำให้', 'ได้แก่', 'เพราะ', 'จน', 'ขึ้น', 'ลง']);

/** Conservative S-stemmer (Harman 1991) plus Porter's -sses/-ches/-xes rule: folds plurals without mangling technical terms. */
function stemEnglish(word) {
  if (word.length <= 3) return word;
  if (word.endsWith('ies') && !/(eies|aies)$/.test(word)) return `${word.slice(0, -3)}y`;
  // Porter 1a: "classes" -> "class", "boxes"/"churches" -> "box"/"church", so they match the singular.
  if (/(sses|[cs]hes|xes|zzes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('es') && !/(aes|ees|oes)$/.test(word)) return word.slice(0, -1);
  if (word.endsWith('s') && !/(us|ss)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** Terms for BM25: ICU word segments, case/width folded, stopwords removed, plurals folded. */
export function tokenize(text) {
  const terms = [];
  for (const seg of wordSegmenter.segment((text ?? '').normalize('NFKC').toLowerCase())) {
    if (!seg.isWordLike) continue;
    const w = seg.segment;
    if (THAI.test(w)) {
      if (!TH_STOP.has(w)) terms.push(w);
    } else if (/^\d+$/.test(w)) {
      terms.push(w);
    } else if (w.length > 1 && !EN_STOP.has(w)) {
      terms.push(stemEnglish(w));
    }
  }
  return terms;
}

export function termFrequencies(text) {
  const tf = new Map();
  for (const t of tokenize(text)) tf.set(t, (tf.get(t) ?? 0) + 1);
  return tf;
}
