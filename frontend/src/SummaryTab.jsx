import { useEffect, useMemo, useRef } from 'react';
import { useParams } from 'react-router-dom';
import DOMPurify from 'dompurify';
import { useDecks } from './lib/DeckContext';
import openDiagramInNewTab from './lib/openDiagram';
import { useSourceViewer } from './components/sources/SourceViewer.jsx';

// Mermaid is large; load it only when a summary actually contains a diagram.
let mermaidPromise = null;
function loadMermaid() {
  mermaidPromise ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'default',
      securityLevel: 'strict',
      flowchart: { htmlLabels: true },
      themeVariables: { fontSize: '20px' },
    });
    return mermaid;
  });
  return mermaidPromise;
}

// The summary is LLM-written HTML: sanitize it, keeping the citation markers' data attributes.
function sanitize(html) {
  return DOMPurify.sanitize(html.replace(/ า/g, 'ำ').normalize('NFC'), {
    ADD_ATTR: ['data-chunk-id', 'data-document-id', 'data-page'],
    FORBID_TAGS: ['style', 'form', 'input', 'button'],
  });
}

export default function SummaryTab() {
  const { id } = useParams();
  const { decks } = useDecks();
  const { openSource } = useSourceViewer();
  const deck = decks.find((d) => String(d.id) === id);
  const containerRef = useRef(null);
  const html = useMemo(() => sanitize(deck?.summaryHtml ?? ''), [deck?.summaryHtml]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const nodes = Array.from(container.querySelectorAll('.mermaid:not([data-processed])'));
    if (!nodes.length) return;
    let cancelled = false;

    (async () => {
      const mermaid = await loadMermaid();
      for (const el of nodes) {
        try {
          await mermaid.parse(el.textContent.trim());
        } catch (err) {
          console.warn('Mermaid parse failed:', err);
          el.remove();
        }
      }
      if (cancelled) return;
      const valid = nodes.filter((el) => el.isConnected);
      try {
        await mermaid.run({ nodes: valid });
      } catch (err) {
        console.warn('Mermaid render failed:', err);
        valid.forEach((el) => el.remove());
        return;
      }
      valid.forEach((block) => {
        block.style.cursor = 'zoom-in';
        block.title = 'Open diagram in a new tab';
        block.addEventListener('click', () => {
          const svg = block.querySelector('svg');
          if (svg) openDiagramInNewTab(svg);
        });
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [html]);

  // Citation markers are plain HTML (<sup class="cite" data-chunk-id ...>), so delegate clicks.
  function handleClick(e) {
    const cite = e.target.closest?.('.cite[data-chunk-id]');
    if (!cite) return;
    openSource({
      chunkId: cite.dataset.chunkId,
      documentId: cite.dataset.documentId,
      page: Number(cite.dataset.page) || null,
    });
  }

  if (!deck) return <p className="p-4 text-gray-500">Deck not found</p>;

  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-6 shadow-sm">
      {deck.sources?.length > 0 && (
        <p className="mb-4 text-sm text-gray-500">
          Summary of {deck.sources.map((s) => s.filename).join(', ')}. Click a page marker to see the passage it came from.
        </p>
      )}
      <div
        ref={containerRef}
        onClick={handleClick}
        className="summary-body prose max-w-none text-black"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
