import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ExternalLink, FileText, X } from 'lucide-react';
import { apiJson, documentFileUrl } from '../../lib/api.js';

const SourceCtx = createContext({ openSource: () => {} });
export const useSourceViewer = () => useContext(SourceCtx);

export const pageLabel = (page, pageEnd) =>
  !page ? '' : pageEnd && pageEnd !== page ? `pp. ${page}–${pageEnd}` : `p. ${page}`;

/**
 * App-wide modal that shows the exact passage behind a citation, with a link that opens
 * the original PDF at the cited page.
 */
export function SourceViewerProvider({ children }) {
  const [target, setTarget] = useState(null);
  const [chunk, setChunk] = useState(null);
  const [error, setError] = useState('');

  const openSource = useCallback((ref) => {
    if (!ref?.chunkId) return;
    setTarget(ref);
    setChunk(null);
    setError('');
  }, []);

  useEffect(() => {
    if (!target) return;
    const ctrl = new AbortController();
    apiJson(`/chunks/${target.chunkId}`, { signal: ctrl.signal })
      .then(setChunk)
      .catch((err) => {
        if (err.name !== 'AbortError') {
          setError(err.status === 404 ? 'This source is no longer available on the server.' : err.message);
        }
      });
    return () => ctrl.abort();
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e) => e.key === 'Escape' && setTarget(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target]);

  const page = chunk?.pageStart ?? target?.page;
  const documentId = chunk?.documentId ?? target?.documentId;

  return (
    <SourceCtx.Provider value={{ openSource }}>
      {children}
      {target && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onClick={() => setTarget(null)}
          role="presentation"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="source-viewer-title"
            className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white text-gray-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-start justify-between gap-4 border-b border-gray-100 px-5 py-4">
              <div className="min-w-0">
                <h2 id="source-viewer-title" className="flex items-center gap-2 font-semibold">
                  <FileText className="h-4 w-4 shrink-0 text-blue-600" />
                  <span className="truncate">{chunk?.filename ?? target.filename ?? 'Source'}</span>
                </h2>
                <p className="mt-0.5 text-sm text-gray-500">
                  {pageLabel(page, chunk?.pageEnd ?? target.pageEnd)}
                  {chunk?.heading ? ` · ${chunk.heading}` : ''}
                </p>
              </div>
              <button onClick={() => setTarget(null)} className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100" aria-label="Close">
                <X className="h-5 w-5" />
              </button>
            </header>
            <div className="overflow-y-auto px-5 py-4">
              {error ? (
                <p className="text-sm text-red-600">{error}</p>
              ) : !chunk ? (
                <div className="space-y-2" aria-busy="true">
                  {[0, 1, 2].map((i) => <div key={i} className="h-4 animate-pulse rounded bg-gray-100" />)}
                </div>
              ) : (
                <blockquote className="whitespace-pre-wrap border-l-4 border-blue-200 pl-4 leading-relaxed text-gray-800">
                  {chunk.content}
                </blockquote>
              )}
            </div>
            {documentId && (
              <footer className="border-t border-gray-100 px-5 py-3">
                <a
                  href={documentFileUrl(documentId, page)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
                >
                  Open PDF at {pageLabel(page)} <ExternalLink className="h-4 w-4" />
                </a>
              </footer>
            )}
          </div>
        </div>
      )}
    </SourceCtx.Provider>
  );
}
