// Show Answer, then SM-2 ratings (Again / Hard / Good / Easy) plus the AI helpers.

import { Lightbulb } from "lucide-react";
import { RATINGS, formatInterval, previewIntervals } from "../../lib/sm2.js";

const RATING_STYLES = {
  again: "bg-red-600 hover:bg-red-700",
  hard: "bg-amber-500 hover:bg-amber-600",
  good: "bg-green-600 hover:bg-green-700",
  easy: "bg-sky-600 hover:bg-sky-700",
};

export default function FlashcardControls({
  card,
  showAnswer,
  onShowAnswer,
  onRate,
  onAI,
  onAddMore,
  loadingAi
}) {
  if (!showAnswer) {
    return (
      <button
        onClick={onShowAnswer}
        className="px-6 py-2 bg-blue-600 text-white rounded hover:bg-blue-700"
      >
        Show Answer
      </button>
    );
  }
  const preview = card ? previewIntervals(card) : {};
  return (
    <div className="flex flex-wrap justify-between gap-4 tabby">
      <div className="flex flex-wrap justify-center gap-2" role="group" aria-label="How well did you remember?">
        {RATINGS.map((r) => (
          <button
            key={r.key}
            onClick={() => onRate(r.quality)}
            className={`flex min-w-20 flex-col items-center rounded px-4 py-1.5 text-white ${RATING_STYLES[r.key]}`}
          >
            <span className="font-semibold">{r.label}</span>
            {preview[r.key] !== undefined && (
              <span className="text-xs opacity-85">{formatInterval(preview[r.key])}</span>
            )}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <button
          onClick={onAI}
          disabled={loadingAi}
          className="px-6 py-2 bg-indigo-600 text-white rounded hover:bg-indigo-700 flex items-center gap-2 ai-x-button button animated-gradient"
        >
          <Lightbulb size={20} />
          AI Explanation
        </button>
        <button
          onClick={onAddMore}
          className="px-6 py-2 bg-gray-500 text-white rounded hover:bg-gray-600 add-more-button button"
        >
          Add More Like This
        </button>
      </div>
    </div>
  );
}
