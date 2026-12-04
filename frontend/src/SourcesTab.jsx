import { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ExternalLink, FileText, Loader2, Search, Sparkles, Trash2, Upload } from 'lucide-react';
import { useDecks } from './lib/DeckContext.jsx';
import { apiJson, documentFileUrl, streamNdjson } from './lib/api.js';
import { useNotebook } from './lib/useNotebook.js';
import { pageLabel, useSourceViewer } from './components/sources/SourceViewer.jsx';

const MAX_UPLOAD_MB = Number(import.meta.env.VITE_MAX_UPLOAD_MB) || 25;

export default function SourcesTab() {
  const { id } = useParams();
  const { decks, setDecks, learningPrefs } = useDecks();
  const deck = decks.find((d) => String(d.id) === id);
  const notebookId = deck?.notebookId ?? deck?.id;
  const { documents, loading, error, refresh } = useNotebook(notebookId);
  const inputRef = useRef(null);
  const [job, setJob] = useState(null); // { label, message, progress }

  if (!deck) return null;
  const nb = encodeURIComponent(notebookId);

  async function upload(file) {
    if (!file) return;
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return alert(`File too large. Maximum size is ${MAX_UPLOAD_MB} MB.`);
    const form = new FormData();
    form.append('pdf', file);
    setJob({ label: `Indexing ${file.name}`, message: 'Uploading…', progress: 0 });
    try {
      await streamNdjson(`/notebooks/${nb}/documents`, {
        body: form,
        onEvent: (e) => {
          if (e.type === 'progress') setJob((j) => ({ ...j, message: e.message ?? j.message, progress: e.progress ?? j.progress }));
          if (e.type === 'document' && e.duplicate) alert('This PDF is already in the deck.');
        },
      });
      if (!deck.notebookId) setDecks((all) => all.map((d) => (d.id === deck.id ? { ...d, notebookId } : d)));
      await refresh();
    } catch (err) {
      alert(`Could not add source: ${err.message}`);
    } finally {
      setJob(null);
    }
  }

  async function remove(doc) {
    if (!window.confirm(`Remove "${doc.filename}" from this deck? Cards already made from it are kept.`)) return;
    await apiJson(`/notebooks/${nb}/documents/${doc.id}`, { method: 'DELETE' }).catch((err) => alert(err.message));
    refresh();
  }

  async function generateFrom(doc) {
    setJob({ label: `Writing cards from ${doc.filename}`, message: 'Selecting passages…', progress: 0.05 });
    try {
      let generated = null;
      await streamNdjson(`/notebooks/${nb}/generate`, {
        body: { documentIds: [doc.id], learningPrefs },
        onEvent: (e) => {
          if (e.type === 'progress') setJob((j) => ({ ...j, message: e.message ?? j.message, progress: e.progress ?? j.progress }));
          if (e.type === 'deck') generated = e.deck;
        },
      });
      if (!generated) return;
      setDecks((all) => all.map((d) => {
        if (d.id !== deck.id) return d;
        const cards = [...d.cards, ...generated.cards];
        return { ...d, cards, total: cards.length, due: (d.due ?? 0) + generated.cards.length, quiz: [...(d.quiz ?? []), ...generated.quiz] };
      }));
      alert(`Added ${generated.cards.length} flashcards and ${generated.quiz.length} quiz questions.`);
    } catch (err) {
      alert(`Generation failed: ${err.message}`);
    } finally {
      setJob(null);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="rounded-2xl border border-gray-100 bg-white p-6 shadow-sm">
        <div className="mb-4 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Sources</h2>
            <p className="text-sm text-gray-500">Chat answers, explanations and grading are grounded in these PDFs.</p>
          </div>
          <button
            onClick={() => inputRef.current?.click()}
            disabled={!!job}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" /> Add PDF
          </button>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf"
            hidden
            onChange={(e) => {
              upload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>

        {job && (
          <div className="mb-4 rounded-xl border border-blue-100 bg-blue-50 p-4" aria-live="polite">
            <p className="mb-2 flex items-center gap-2 text-sm font-medium text-blue-800">
              <Loader2 className="h-4 w-4 animate-spin" /> {job.label}
            </p>
            <div className="h-2 overflow-hidden rounded-full bg-blue-100">
              <div className="h-full rounded-full bg-blue-600 transition-all" style={{ width: `${Math.round((job.progress ?? 0) * 100)}%` }} />
            </div>
            <p className="mt-1.5 text-xs text-blue-700">{job.message}</p>
          </div>
        )}

        {error && <p className="text-sm text-red-600">Could not reach the server: {error}</p>}
        {loading && !documents.length ? (
          <div className="h-16 animate-pulse rounded-xl bg-gray-50" />
        ) : documents.length === 0 ? (
          <p className="rounded-xl border border-dashed border-gray-200 p-6 text-center text-sm text-gray-500">
            No PDFs yet. Add one to enable cited chat, grounded explanations and source-aware grading for this deck.
          </p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {documents.map((doc) => (
              <li key={doc.id} className="flex items-center gap-3 py-3">
                <FileText className="h-8 w-8 shrink-0 text-red-500" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-gray-900">{doc.filename}</p>
                  <p className="text-xs text-gray-500">
                    {doc.pageCount} pages · {doc.chunkCount} indexed passages{doc.language && doc.language !== 'und' ? ` · ${doc.language.toUpperCase()}` : ''}
                  </p>
                </div>
                <button onClick={() => generateFrom(doc)} disabled={!!job} title="Generate more cards and quiz questions from this source" className="rounded-lg p-2 text-gray-500 hover:bg-violet-50 hover:text-violet-700 disabled:opacity-40">
                  <Sparkles className="h-5 w-5" />
                </button>
                <a href={documentFileUrl(doc.id)} target="_blank" rel="noreferrer" title="Open PDF" className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 hover:text-gray-800">
                  <ExternalLink className="h-5 w-5" />
                </a>
                <button onClick={() => remove(doc)} disabled={!!job} title="Remove source" className="rounded-lg p-2 text-gray-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-40">
                  <Trash2 className="h-5 w-5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {documents.length > 0 && <SearchInspector notebookId={notebookId} />}
    </div>
  );
}

const MODES = [
  { key: 'hybrid', label: 'Hybrid + rerank' },
  { key: 'vector', label: 'Vector only' },
  { key: 'bm25', label: 'BM25 only' },
];

/** Shows what each retrieval stage returns, so the hybrid pipeline can be compared live. */
function SearchInspector({ notebookId }) {
  const { openSource } = useSourceViewer();
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState('hybrid');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  async function run(e, nextMode = mode) {
    e?.preventDefault();
    if (!query.trim()) return;
    setBusy(true);
    try {
      setResult(await apiJson(`/notebooks/${encodeURIComponent(notebookId)}/search`, {
        method: 'POST',
        body: { query, mode: nextMode, rerank: nextMode === 'hybrid', topK: 6 },
      }));
    } catch (err) {
      alert(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-gray-100 bg-white p-6 shadow-sm">
      <h2 className="text-lg font-semibold text-gray-900">Search inspector</h2>
      <p className="mb-4 text-sm text-gray-500">See which passages each retriever finds for a query.</p>
      <form onSubmit={run} className="mb-3 flex gap-2">
        <div className="flex flex-1 items-center gap-2 rounded-lg border border-gray-200 px-3 focus-within:border-blue-400">
          <Search className="h-4 w-4 text-gray-400" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. what causes flash floods" aria-label="Search query" className="flex-1 bg-transparent py-2 text-gray-900 outline-none" />
        </div>
        <button disabled={busy || !query.trim()} className="rounded-lg bg-gray-900 px-4 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-40">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Search'}
        </button>
      </form>
      <div className="mb-4 flex flex-wrap gap-2">
        {MODES.map((m) => (
          <button
            key={m.key}
            onClick={() => {
              setMode(m.key);
              if (result) run(null, m.key);
            }}
            className={`rounded-full px-3 py-1 text-xs font-medium ${mode === m.key ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
          >
            {m.label}
          </button>
        ))}
      </div>
      {result && (
        <>
          <p className="mb-2 text-xs text-gray-400">
            {Object.entries(result.timings).map(([k, v]) => `${k} ${v} ms`).join(' · ')}
          </p>
          <ol className="space-y-2">
            {result.results.map((r) => (
              <li key={r.chunkId}>
                <button onClick={() => openSource(r)} className="w-full rounded-xl border border-gray-100 p-3 text-left hover:border-blue-200 hover:bg-blue-50/40">
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-gray-800">#{r.n}</span>
                    <span className="text-gray-500">{pageLabel(r.page, r.pageEnd)}</span>
                    {r.ranks?.vector && <span className="rounded bg-indigo-50 px-1.5 text-indigo-700">vector #{r.ranks.vector}</span>}
                    {r.ranks?.bm25 && <span className="rounded bg-amber-50 px-1.5 text-amber-700">BM25 #{r.ranks.bm25}</span>}
                    {typeof r.scores?.rerank === 'number' && <span className="rounded bg-emerald-50 px-1.5 text-emerald-700">rerank {r.scores.rerank.toFixed(3)}</span>}
                  </div>
                  <p className="line-clamp-2 text-sm text-gray-700">{r.content}</p>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
