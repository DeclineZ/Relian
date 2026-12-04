/**
 * Query routing. "Summarize this", "what are the key terms?" or "what do students confuse?"
 * are about the whole document, not one passage: similarity search returns an arbitrary
 * slice and a cross-encoder scores every passage near zero (which looks like "off-topic").
 * Those questions are answered from a coverage sample of the notebook instead.
 */
const BROAD_EN = new RegExp(
  [
    'summar(y|ise|ize|ising|izing)',
    'overview',
    'outline',
    'tl;?dr',
    'eli5',
    "like i'?m (5|five)",
    '(key|main|important|core|big) (ideas?|points?|terms?|concepts?|takeaways?|topics?|themes?|facts?)',
    'what (is|are) (this|these|the|my) (document|material|pdf|notes?|chapters?|sources?|files?|lessons?)( all)? about',
    '(likely|easy|most likely) to (confuse|mix up|forget)',
    'common (mistakes|misconceptions|confusions)',
    'study (guide|plan)',
    '(quiz|test) me',
    'explain (it|this|everything|the (whole|entire))',
  ].join('|'),
  'i',
);

const BROAD_TH = /สรุป|ภาพรวม|ใจความ|ประเด็น(สำคัญ|หลัก)|คำศัพท์สำคัญ|คำสำคัญ|เนื้อหา(หลัก|ทั้งหมด|สำคัญ)|เกี่ยวกับอะไร|มักสับสน|เข้าใจผิด|ทบทวน|ออกข้อสอบ|ถามคำถาม(ฉัน|ผม|หนู)/;

export function isBroadQuestion(text) {
  const t = (text ?? '').trim();
  return BROAD_EN.test(t) || BROAD_TH.test(t);
}
