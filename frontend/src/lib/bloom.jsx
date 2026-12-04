// Bloom's revised taxonomy, lowest to highest cognitive level.
export const BLOOM = [
  { level: 'Remembering', short: 'Remember', text: 'text-sky-700', bg: 'bg-sky-50', border: 'border-sky-200' },
  { level: 'Understanding', short: 'Understand', text: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200' },
  { level: 'Applying', short: 'Apply', text: 'text-amber-700', bg: 'bg-amber-50', border: 'border-amber-200' },
  { level: 'Analyzing', short: 'Analyze', text: 'text-orange-700', bg: 'bg-orange-50', border: 'border-orange-200' },
  { level: 'Evaluating', short: 'Evaluate', text: 'text-rose-700', bg: 'bg-rose-50', border: 'border-rose-200' },
  { level: 'Creating', short: 'Create', text: 'text-violet-700', bg: 'bg-violet-50', border: 'border-violet-200' },
];

const FALLBACK = { level: 'Manual', short: 'Manual', text: 'text-gray-600', bg: 'bg-gray-50', border: 'border-gray-200' };

export const bloomInfo = (level) => BLOOM.find((b) => b.level === level) ?? { ...FALLBACK, level: level || 'Manual', short: level || 'Manual' };

export function BloomBadge({ level, className = '' }) {
  const b = bloomInfo(level);
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${b.text} ${b.bg} ${b.border} ${className}`}>
      {b.short}
    </span>
  );
}
