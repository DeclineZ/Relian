import { FileText } from 'lucide-react';
import { pageLabel, useSourceViewer } from './SourceViewer.jsx';

/** Inline marker for one cited source: shows its number, hover shows file + page. */
export function CitationMarker({ source, label }) {
  const { openSource } = useSourceViewer();
  if (!source) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        openSource(source);
      }}
      title={`${source.filename}, ${pageLabel(source.page, source.pageEnd)}`}
      className="mx-0.5 inline-flex h-5 min-w-5 -translate-y-0.5 items-center justify-center rounded-md bg-blue-100 px-1! py-0! align-middle text-[11px] font-semibold text-blue-700 hover:bg-blue-200"
    >
      {label ?? source.n}
    </button>
  );
}

/** Row of page chips for a card / quiz item / answer. */
export function SourceChips({ citations, className = '' }) {
  const { openSource } = useSourceViewer();
  if (!citations?.length) return null;
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {citations.map((c) => (
        <button
          key={`${c.chunkId}-${c.n}`}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            openSource(c);
          }}
          title={c.snippet}
          className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2! py-0.5! text-xs font-medium text-blue-700 hover:bg-blue-100"
        >
          <FileText className="h-3 w-3" />
          {pageLabel(c.page, c.pageEnd)}
        </button>
      ))}
    </div>
  );
}
