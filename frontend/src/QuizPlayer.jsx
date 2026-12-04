import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, Circle, CircleDot, Clock } from 'lucide-react';
import { useDecks } from './lib/DeckContext';
import { apiJson } from './lib/api.js';
import { calculateNext, formatInterval, qualityFromPercent } from './lib/sm2.js';
import { BloomBadge } from './lib/bloom.jsx';
import { SourceChips } from './components/sources/Citations.jsx';
import './mobileLandscape.css';

const STATUS = {
  covered: { icon: CheckCircle2, className: 'text-green-600', label: 'Covered' },
  partial: { icon: CircleDot, className: 'text-amber-500', label: 'Partly covered' },
  missing: { icon: Circle, className: 'text-red-500', label: 'Missing' },
};

const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

export default function QuizPlayer() {
  const { id, idx } = useParams();
  const qIndex = Number(idx);
  const navigate = useNavigate();
  const { decks, setDecks, setUserXP } = useDecks();
  const deck = decks.find((d) => String(d.id) === id);
  const item = deck?.quiz?.[qIndex];

  const [answer, setAnswer] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [showModel, setShowModel] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [qSeconds, setQSeconds] = useState(0);
  const [loadingEval, setLoadingEval] = useState(false);
  const [xpMessage, setXpMessage] = useState('');
  const textareaRef = useRef(null);
  const feedbackRef = useRef(null);

  useEffect(() => {
    textareaRef.current?.focus();
    setAnswer('');
    setResult(null);
    setError('');
    setShowModel(false);
    setQSeconds(0);
    const t = setInterval(() => setQSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [qIndex]);

  useEffect(() => {
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);

  if (!deck || !item) return <div className="p-8 text-black">Question not found.</div>;

  const totalQs = deck.quiz.length;
  const go = (i) => navigate(`/deck/${deck.id}/quiz/${i}`);
  const isAnswerBlank = answer.trim().length === 0;

  async function evaluate() {
    if (isAnswerBlank) return textareaRef.current?.focus();
    setLoadingEval(true);
    setError('');
    const time = qSeconds;
    try {
      const data = await apiJson('/grade', {
        method: 'POST',
        body: {
          question: item.question,
          answer: item.answer,
          key_points: item.key_points ?? [],
          studentAnswer: answer,
          notebookId: deck.notebookId ?? deck.id,
          chunkIds: (item.citations ?? []).map((c) => c.chunkId).filter(Boolean),
        },
      });
      setResult(data);

      // The grade feeds SM-2, so quiz questions are scheduled like flashcards.
      const quality = data.quality ?? qualityFromPercent(data.percent);
      const schedule = calculateNext(item, quality);
      setDecks((all) => all.map((d) => (d.id !== deck.id ? d : {
        ...d,
        quiz: d.quiz.map((q, i) => (i === qIndex ? { ...q, ...schedule, lastPercent: data.percent } : q)),
      })));
      setResult((r) => ({ ...r, nextInterval: schedule.interval }));

      const xp = Math.max(5, Math.round(data.percent / 10));
      setUserXP((prev) => prev + xp);
      setXpMessage(`Good job! +${xp} XP`);
      setTimeout(() => setXpMessage(''), 2000);
      setTimeout(() => feedbackRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);

      const key = `quiz-${deck.id}-${qIndex}-best`;
      const prevBest = JSON.parse(localStorage.getItem(key) || 'null');
      const record = { ...data, answer: answer.trim(), time };
      if (
        !prevBest ||
        record.percent > (prevBest.percent ?? 0) ||
        (record.percent === prevBest.percent && record.time < (prevBest.time ?? Infinity))
      ) {
        localStorage.setItem(key, JSON.stringify(record));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingEval(false);
    }
  }

  return (
    <div className="smartquiz-container flex h-screen w-full flex-col items-center overflow-y-auto bg-gray-50">
      <header className="flex w-full max-w-6xl items-center justify-between px-4 py-6">
        <button onClick={() => navigate(`/deck/${deck.id}`)} className="flex items-center gap-2 text-blue-600">
          <ArrowLeft size={20} color="blue" /> Exit
        </button>
        <span className="text-sm text-gray-700">
          Q {qIndex + 1} / {totalQs} | Elapsed Time: {fmtTime(seconds)}
        </span>
      </header>
      <div className="flex items-center gap-2 text-lg font-semibold text-gray-700">
        <Clock size={22} /> {qSeconds} sec
      </div>

      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-6">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            {item.bloom && <BloomBadge level={item.bloom} />}
          </div>
          <h2 className="text-xl font-semibold text-blue-700 lg:text-2xl">{`Q${qIndex + 1} — ${item.question}`}</h2>
        </div>

        <textarea
          ref={textareaRef}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder={/^(th|thai)$/i.test(deck.language ?? '') ? 'พิมพ์คำตอบของคุณที่นี่…' : 'Type your answer here…'}
          aria-label="Your answer"
          className="h-30 w-full resize-none overflow-y-auto rounded-lg border p-4 text-black outline-none focus:ring-2 focus:ring-blue-500 md:h-40"
        />

        <div className="flex flex-col-reverse items-stretch justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex gap-2">
            <button
              onClick={() => go(qIndex - 1)}
              disabled={qIndex === 0}
              className="inline-flex items-center gap-2 rounded-md bg-gray-100 px-4 py-2 text-gray-700 hover:bg-gray-200 disabled:opacity-40"
            >
              <ArrowLeft size={18} /> Back
            </button>
            <button
              onClick={() => go(qIndex + 1)}
              disabled={qIndex + 1 >= totalQs}
              className="inline-flex items-center gap-2 rounded-md bg-blue-100 px-4 py-2 text-blue-800 hover:bg-blue-200 disabled:opacity-40"
            >
              Next <ArrowRight size={18} />
            </button>
          </div>
          <button
            onClick={evaluate}
            disabled={loadingEval || isAnswerBlank}
            className="inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-white transition hover:bg-blue-700 active:scale-[.97] disabled:opacity-50"
          >
            <CheckCircle2 size={18} /> Check Answer
          </button>
        </div>

        {error && (
          <p className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4" /> Could not grade this answer: {error}
          </p>
        )}

        {result && <Feedback ref={feedbackRef} result={result} item={item} showModel={showModel} onToggleModel={() => setShowModel((v) => !v)} />}
      </div>

      {loadingEval && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-4 rounded bg-white p-6 shadow">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
            <p className="text-black">Grading against the rubric…</p>
          </div>
        </div>
      )}
      {xpMessage && <div className="xp-message">{xpMessage}</div>}
    </div>
  );
}

function Feedback({ ref, result, item, showModel, onToggleModel }) {
  const tone = result.percent >= 75 ? 'border-green-200 bg-green-50' : result.percent >= 50 ? 'border-amber-200 bg-amber-50' : 'border-red-200 bg-red-50';
  return (
    <div ref={ref} className={`space-y-4 rounded-xl border p-5 text-gray-800 ${tone}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-2xl font-bold">{result.percent}%</p>
        {result.nextInterval !== undefined && (
          <p className="text-sm text-gray-600">Next review in {formatInterval(result.nextInterval)}</p>
        )}
      </div>

      {result.key_points?.length > 0 && (
        <div>
          <h4 className="mb-2 font-semibold">Rubric</h4>
          <ul className="space-y-2">
            {result.key_points.map((k, i) => {
              const s = STATUS[k.status] ?? STATUS.missing;
              const Icon = s.icon;
              return (
                <li key={i} className="flex gap-2">
                  <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${s.className}`} aria-label={s.label} />
                  <div>
                    <p>{k.point}</p>
                    {k.evidence && <p className="text-sm italic text-gray-500">“{k.evidence}”</p>}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {result.misconceptions?.length > 0 && (
        <div>
          <h4 className="mb-1 font-semibold text-red-700">Misconceptions</h4>
          <ul className="list-disc space-y-1 pl-5 text-red-700">
            {result.misconceptions.map((m, i) => <li key={i}>{m}</li>)}
          </ul>
        </div>
      )}

      {result.positive?.length > 0 && <p className="text-green-700">✅ {result.positive.join(' · ')}</p>}
      {result.negative?.length > 0 && <p className="text-red-700">❌ {result.negative.join(' · ')}</p>}
      {result.suggestion && <p className="text-blue-700">💡 {result.suggestion}</p>}

      <div className="border-t border-black/5 pt-3">
        <button onClick={onToggleModel} className="text-sm font-medium text-blue-700 hover:underline">
          {showModel ? 'Hide model answer' : 'Show model answer'}
        </button>
        {showModel && <p className="mt-2 rounded-lg bg-white/70 p-3">{item.answer}</p>}
      </div>

      {(result.references?.length > 0 || item.citations?.length > 0) && (
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500">Check the source</p>
          <SourceChips citations={result.references?.length ? result.references : item.citations} />
        </div>
      )}
    </div>
  );
}
