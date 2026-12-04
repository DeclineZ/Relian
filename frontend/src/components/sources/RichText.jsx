import { Fragment } from 'react';
import { CitationMarker } from './Citations.jsx';

/**
 * Minimal, XSS-safe Markdown for model output: paragraphs, bullet/numbered lists,
 * **bold**, *italic*, `code`, and [S#] citation markers. Everything renders as React
 * text nodes, so no HTML from the model ever reaches the DOM.
 */
function inline(text, sources, keyPrefix) {
  const parts = text.split(/(\[S\d+\]|\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g);
  return parts.map((part, i) => {
    const key = `${keyPrefix}-${i}`;
    const cite = part.match(/^\[S(\d+)\]$/);
    if (cite) {
      const n = Number(cite[1]);
      return <CitationMarker key={key} source={sources?.find((s) => s.n === n)} />;
    }
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={key}>{part.slice(2, -2)}</strong>;
    if (/^`[^`]+`$/.test(part)) return <code key={key} className="rounded bg-gray-100 px-1 text-[0.9em]">{part.slice(1, -1)}</code>;
    if (/^\*[^*\s][^*]*\*$/.test(part)) return <em key={key}>{part.slice(1, -1)}</em>;
    return <Fragment key={key}>{part}</Fragment>;
  });
}

export default function RichText({ text, sources, className = '' }) {
  const blocks = [];
  let list = null;
  (text ?? '').split('\n').forEach((raw) => {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const type = bullet ? 'ul' : 'ol';
      if (!list || list.type !== type) {
        list = { type, items: [] };
        blocks.push(list);
      }
      list.items.push((bullet ?? numbered)[1]);
      return;
    }
    list = null;
    if (!line.trim()) return;
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    blocks.push({ type: heading ? 'h' : 'p', text: heading ? heading[1] : line });
  });

  return (
    <div className={`space-y-2 leading-relaxed ${className}`}>
      {blocks.map((b, i) => {
        if (b.type === 'ul' || b.type === 'ol') {
          const List = b.type;
          return (
            <List key={i} className={`${b.type === 'ul' ? 'list-disc' : 'list-decimal'} space-y-1 pl-5`}>
              {b.items.map((item, j) => <li key={j}>{inline(item, sources, `${i}-${j}`)}</li>)}
            </List>
          );
        }
        if (b.type === 'h') return <p key={i} className="font-semibold">{inline(b.text, sources, i)}</p>;
        return <p key={i}>{inline(b.text, sources, i)}</p>;
      })}
    </div>
  );
}
