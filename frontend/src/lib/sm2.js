// SuperMemo-2 (Wozniak, 1990) spaced repetition.
//
//   quality q in 0..5 (0 = blackout, 3 = correct with effort, 5 = perfect recall)
//   q < 3  -> repetition resets, review again soon (1 day; "Again" re-queues in-session)
//   EF' = max(1.3, EF + 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))
//   q >= 3 -> interval: 1 day, then 6 days, then previous interval * EF'
//
// Cards (Again/Hard/Good/Easy) and graded quiz answers (percent -> quality) share this.

const DAY = 24 * 60 * 60 * 1000;

export const RATINGS = [
  { key: 'again', label: 'Again', quality: 1 },
  { key: 'hard', label: 'Hard', quality: 3 },
  { key: 'good', label: 'Good', quality: 4 },
  { key: 'easy', label: 'Easy', quality: 5 },
];

export function calculateNext(item, quality, now = Date.now()) {
  const q = Math.max(0, Math.min(5, Math.round(quality)));
  let repetition = Number.isFinite(item.repetition) ? item.repetition : 0;
  let interval = Number.isFinite(item.interval) ? item.interval : 0;
  let efactor = Number.isFinite(item.efactor) ? item.efactor : 2.5;

  // EF is updated before the interval (as in the widely used "supermemo" variant), so
  // Hard / Good / Easy give visibly different intervals instead of all using the old EF.
  efactor = Math.max(1.3, efactor + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
  efactor = Math.round(efactor * 1000) / 1000;
  if (q < 3) {
    repetition = 0;
    interval = 1;
  } else {
    repetition += 1;
    if (repetition === 1) interval = 1;
    else if (repetition === 2) interval = 6;
    else interval = Math.round(interval * efactor);
  }

  return { repetition, interval, efactor, nextReview: now + interval * DAY, lastReviewed: now };
}

/** Preview the interval each rating would give (shown under the buttons). */
export function previewIntervals(item) {
  return Object.fromEntries(RATINGS.map((r) => [r.key, calculateNext(item, r.quality).interval]));
}

export function isDue(item, now = Date.now()) {
  const next = item?.nextReview;
  if (next === undefined || next === null) return true;
  const t = typeof next === 'number' ? next : new Date(next).getTime();
  return !Number.isFinite(t) || t <= now;
}

export function formatInterval(days) {
  if (days < 1) return '<1d';
  if (days < 30) return `${days}d`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${(days / 365).toFixed(1)}y`;
}

/** Quiz grades map onto SM-2 quality the same way the backend does. */
export function qualityFromPercent(pct) {
  if (pct >= 90) return 5;
  if (pct >= 75) return 4;
  if (pct >= 60) return 3;
  if (pct >= 40) return 2;
  if (pct >= 20) return 1;
  return 0;
}
