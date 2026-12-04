import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ChevronDown, ChevronUp, FileText, MessageSquare, Send, Square, Trash2 } from 'lucide-react';
import { useDecks } from './lib/DeckContext.jsx';
import { streamNdjson } from './lib/api.js';
import { useNotebook } from './lib/useNotebook.js';
import RichText from './components/sources/RichText.jsx';
import { CitationMarker } from './components/sources/Citations.jsx';
import { pageLabel } from './components/sources/SourceViewer.jsx';

const STAGES = {
  rewrite: 'Understanding your question…',
  retrieve: 'Searching your sources…',
  generate: 'Writing an answer…',
};

const SUGGESTIONS = [
  'Summarize the key ideas of this material',
  'What are the most important terms and what do they mean?',
  'Which ideas are students most likely to confuse?',
];

const storageKey = (id) => `chat-${id}`;

function loadHistory(id) {
  try {
    return JSON.parse(localStorage.getItem(storageKey(id))) ?? [];
  } catch {
    return [];
  }
}

export default function ChatTab({ onOpenSources }) {
  const { id } = useParams();
  const { decks } = useDecks();
  const deck = decks.find((d) => String(d.id) === id);
  const notebookId = deck?.notebookId ?? deck?.id;
  const { documents, loading: loadingDocs, error: docsError, refresh } = useNotebook(notebookId);

  const [messages, setMessages] = useState(() => loadHistory(id));
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const abortRef = useRef(null);
  const endRef = useRef(null);

  useEffect(() => {
    localStorage.setItem(storageKey(id), JSON.stringify(messages.filter((m) => !m.pending).slice(-40)));
  }, [id, messages]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const updateLast = (patch) =>
    setMessages((ms) => ms.map((m, i) => (i === ms.length - 1 ? { ...m, ...(typeof patch === 'function' ? patch(m) : patch) } : m)));

  async function send(text) {
    const message = text.trim();
    if (!message || busy) return;
    const history = messages
      .filter((m) => !m.error && m.content)
      .map((m) => ({ role: m.role, content: m.content }))
      .slice(-12);
    setInput('');
    setBusy(true);
    setMessages((ms) => [...ms, { role: 'user', content: message }, { role: 'assistant', content: '', pending: true, stage: 'rewrite' }]);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      await streamNdjson(`/notebooks/${encodeURIComponent(notebookId)}/chat`, {
        body: { message, history },
        signal: ctrl.signal,
        onEvent: (e) => {
          if (e.type === 'status') updateLast({ stage: e.stage });
          else if (e.type === 'sources') updateLast({ sources: e.sources, query: e.query, stats: e.stats });
          else if (e.type === 'delta') updateLast((m) => ({ content: m.content + e.text, stage: 'generate' }));
          else if (e.type === 'done') {
            updateLast((m) => ({
              content: e.answer,
              citations: e.citations,
              grounded: e.grounded,
              retrieval: e.retrieval,
              sources: m.sources,
              pending: false,
              stage: null,
            }));
          }
        },
      });
    } catch (err) {
      updateLast((m) => ({
        pending: false,
        stage: null,
        error: err.name === 'AbortError' ? null : err.message,
        content: m.content || (err.name === 'AbortError' ? '(stopped)' : ''),
      }));
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  if (!deck) return null;

  if (docsError && documents.length === 0) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-red-200 bg-white p-8 text-center">
        <h3 className="mb-1 text-lg font-semibold text-gray-900">Can't reach the ReLian server</h3>
        <p className="mb-5 text-sm text-gray-500">{docsError}</p>
        <button onClick={refresh} className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700">
          Try again
        </button>
      </div>
    );
  }

  if (!loadingDocs && documents.length === 0) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-dashed border-gray-300 bg-white p-10 text-center">
        <FileText className="mx-auto mb-3 h-10 w-10 text-gray-400" />
        <h3 className="mb-1 text-lg font-semibold text-gray-900">No sources to chat with yet</h3>
        <p className="mb-5 text-gray-500">Add a PDF to this deck and ReLian will answer questions from it, citing the exact page.</p>
        <button onClick={onOpenSources} className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700">
          Add a source
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col">
      <div className="flex-1 space-y-5 pb-4">
        {messages.length === 0 && (
          <div className="rounded-2xl border border-gray-100 bg-white p-6 shadow-sm">
            <div className="mb-1 flex items-center gap-2 font-semibold text-gray-900">
              <MessageSquare className="h-5 w-5 text-blue-600" /> Ask your sources
            </div>
            <p className="mb-4 text-sm text-gray-500">
              Answers come only from {documents.length === 1 ? documents[0].filename : `your ${documents.length} sources`}, with a citation for every claim.
            </p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => send(s)} className="rounded-full! border border-gray-200! px-3! py-1.5! text-sm text-gray-700 hover:border-blue-300! hover:bg-blue-50">
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="flex justify-end">
              <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-blue-600 px-4 py-2.5 text-white">{m.content}</div>
            </div>
          ) : (
            <AssistantMessage key={i} message={m} />
          ),
        )}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
        className="sticky bottom-0 flex items-end gap-2 rounded-2xl border border-gray-200 bg-white p-2 shadow-lg"
      >
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send(input);
            }
          }}
          rows={1}
          placeholder="Ask anything about your sources…"
          aria-label="Question"
          className="max-h-40 flex-1 resize-none bg-transparent px-2 py-2 text-gray-900 outline-none"
        />
        {messages.length > 0 && !busy && (
          <button type="button" onClick={() => setMessages([])} title="Clear conversation" className="rounded-xl p-2.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
            <Trash2 className="h-5 w-5" />
          </button>
        )}
        {busy ? (
          <button type="button" onClick={() => abortRef.current?.abort()} title="Stop" className="rounded-xl bg-gray-800 p-2.5 text-white hover:bg-gray-700">
            <Square className="h-5 w-5" />
          </button>
        ) : (
          <button type="submit" disabled={!input.trim()} title="Send" className="rounded-xl bg-blue-600 p-2.5 text-white hover:bg-blue-700 disabled:opacity-40">
            <Send className="h-5 w-5" />
          </button>
        )}
      </form>
    </div>
  );
}

function AssistantMessage({ message: m }) {
  const [showDetails, setShowDetails] = useState(false);
  const sources = m.sources ?? [];
  const cited = new Set((m.citations ?? []).map((c) => c.n));

  return (
    <div className="max-w-[92%] rounded-2xl rounded-bl-md border border-gray-100 bg-white px-5 py-4 text-gray-900 shadow-sm">
      {m.pending && !m.content && (
        <p className="flex items-center gap-2 text-sm text-gray-500">
          <span className="h-2 w-2 animate-pulse rounded-full bg-blue-500" />
          {STAGES[m.stage] ?? 'Thinking…'}
          {m.stage === 'generate' && sources.length > 0 && ` (${sources.length} passages)`}
        </p>
      )}
      {m.content && <RichText text={m.content} sources={sources} />}
      {m.error && <p className="mt-2 text-sm text-red-600">⚠️ {m.error}</p>}

      {!m.pending && cited.size > 0 && (
        <div className="mt-4 border-t border-gray-100 pt-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">Sources</p>
          <ul className="space-y-1.5">
            {sources.filter((s) => cited.has(s.n)).map((s) => (
              <li key={s.n} className="flex items-start gap-2 text-sm">
                <CitationMarker source={s} />
                <span className="min-w-0 text-gray-600">
                  <span className="font-medium text-gray-800">{s.filename}</span>, {pageLabel(s.page, s.pageEnd)}
                  {s.heading ? <span className="text-gray-400"> · {s.heading}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!m.pending && m.retrieval && (
        <div className="mt-3">
          <button onClick={() => setShowDetails((v) => !v)} className="flex items-center gap-1 text-xs text-gray-400 hover:text-gray-600">
            How this answer was found {showDetails ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
          {showDetails && <RetrievalDetails message={m} />}
        </div>
      )}
    </div>
  );
}

function RetrievalDetails({ message: m }) {
  const t = m.retrieval?.timings ?? {};
  return (
    <div className="mt-2 space-y-2 rounded-xl bg-gray-50 p-3 text-xs text-gray-600">
      {m.retrieval?.query && <p><span className="font-semibold">Search query:</span> {m.retrieval.query}</p>}
      <p>
        <span className="font-semibold">Pipeline:</span> vector {t.vector ?? '–'} ms · BM25 {t.bm25 ?? '–'} ms → RRF fusion → rerank {t.rerank ?? '–'} ms
        {t.generate ? ` → answer ${(t.generate / 1000).toFixed(1)} s` : ''}
      </p>
      {m.stats?.reranker && <p><span className="font-semibold">Reranker:</span> {m.stats.reranker}</p>}
      <table className="w-full text-left">
        <thead>
          <tr className="text-gray-400">
            <th className="py-1 font-medium">#</th>
            <th className="font-medium">Page</th>
            <th className="font-medium">Vector rank</th>
            <th className="font-medium">BM25 rank</th>
            <th className="font-medium">Relevance</th>
          </tr>
        </thead>
        <tbody>
          {(m.sources ?? []).map((s) => (
            <tr key={s.n} className="border-t border-gray-200">
              <td className="py-1">S{s.n}</td>
              <td>{pageLabel(s.page, s.pageEnd)}</td>
              <td>{s.ranks?.vector ?? '–'}</td>
              <td>{s.ranks?.bm25 ?? '–'}</td>
              <td>{typeof s.relevance === 'number' ? s.relevance.toFixed(3) : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
