// Drawer with the source-grounded explanation for the current card.

import { ChevronLeft } from "lucide-react";
import RichText from "../sources/RichText.jsx";
import { SourceChips } from "../sources/Citations.jsx";

export default function AIExplanationDrawer({
  open,
  question,
  answer,
  explanation,
  citations,
  loading,
  onClose
}) {
  if (!open) return null;
  return (
    <aside className="fixed inset-y-0 right-0 z-40 flex w-80 flex-col border-l bg-white shadow-lg md:w-96" aria-label="AI explanation">
      <div className="flex items-center gap-2 border-b px-4 py-3">
        <button onClick={onClose} className="rounded p-1 hover:bg-gray-100" aria-label="Close explanation">
          <ChevronLeft size={20} color="black" />
        </button>
        <h2 className="text-lg font-bold text-black">AI Explanation</h2>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-black">
        <p><span className="font-semibold">Q:</span> {question}</p>
        <p><span className="font-semibold">A:</span> {answer}</p>
        <hr />
        {loading ? (
          <div className="flex flex-col items-center gap-3 py-8">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent"></div>
            <p>Fetching explanation...</p>
          </div>
        ) : (
          <>
            <RichText text={explanation} sources={citations} className="leading-relaxed" />
            {citations?.length > 0 && (
              <div>
                <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400">From your sources</p>
                <SourceChips citations={citations} />
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
