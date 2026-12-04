import { useParams, useNavigate } from "react-router-dom";
import { useDecks } from "./lib/DeckContext";
import { useState } from "react";
import {
  BarChart,
  Share2,
  BookOpen,
  CreditCard,
  Brain,
  MessageSquare,
  FileText,
  Settings,
} from "lucide-react";

import SummaryTab from "./SummaryTab";
import StatsPopup from "./StatsPopup";
import FlashcardView from "./FlashcardView";
import SmartQuizView from "./QuizTab";
import ChatTab from "./ChatTab";
import SourcesTab from "./SourcesTab";
import { apiJson } from "./lib/api";
import "./mobileLandscape.css";

// Custom Play icon
const PlayIcon = ({ size = 24, color = "#ffffff" }) => {
  const width = size;
  const height = size;
  const points = [
    `${width * 0.3},${height * 0.2}`,
    `${width * 0.7},${height * 0.5}`,
    `${width * 0.3},${height * 0.8}`,
  ].join(" ");
  const strokeWidth = size * 0.08;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      xmlns="http://www.w3.org/2000/svg"
    >
      <polygon
        points={points}
        fill={color}
        stroke={color}
        strokeLinejoin="round"
        strokeWidth={strokeWidth}
      />
    </svg>
  );
};

export default function DeckDetail() {
  const { decks, setDecks } = useDecks();
  const { id } = useParams();
  const navigate = useNavigate();
  const [showStats, setShowStats] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSharePopup, setShowSharePopup] = useState(false);

  const deck = decks.find((d) => String(d.id) === id);
  if (!deck) {
    return <div className="p-8">Deck not found!</div>;
  }

  const viewMode = deck.viewMode || "summary";
  const notebookId = deck.notebookId ?? deck.id;

  const changeViewMode = (newMode) => {
    setDecks((all) =>
      all.map((d) => (d.id === deck.id ? { ...d, viewMode: newMode } : d))
    );
  };

  const handlePlay = () => {
    if (viewMode === "cards") navigate(`/deck/${deck.id}/play`);
    if (viewMode === "quiz") navigate(`/deck/${deck.id}/quiz/0`);
  };

  const shareLink = `${window.location.origin}/deck/${deck.id}`;
  const copyLink = () => {
    navigator.clipboard.writeText(shareLink);
    alert("Link copied to clipboard!");
  };

  const updateDeck = (patch) =>
    setDecks((all) => all.map((d) => (d.id === deck.id ? { ...d, ...patch } : d)));

  function resetDueDates() {
    const now = Date.now();
    const reset = (item) => ({ ...item, nextReview: now, repetition: 0, interval: 0, efactor: 2.5 });
    updateDeck({
      cards: deck.cards.map(reset),
      quiz: (deck.quiz ?? []).map(reset),
      due: deck.cards.length,
    });
    setShowSettings(false);
  }

  function handleDeleteDeck() {
    if (window.confirm("Delete this deck and its indexed sources? This cannot be undone.")) {
      // Best effort: the deck lives in localStorage, its sources on the server.
      apiJson(`/notebooks/${encodeURIComponent(notebookId)}`, { method: "DELETE" }).catch(() => {});
      localStorage.removeItem(`chat-${deck.id}`);
      setDecks((all) => all.filter((d) => d.id !== deck.id));
      navigate("/");
    }
    setShowSettings(false);
  }

  function handleRename() {
    const newName = prompt("Enter new name for the deck:", deck.name);
    if (newName) updateDeck({ name: newName });
    setShowSettings(false);
  }

  const tabs = [
    { key: "summary", label: "Summary", icon: BookOpen },
    { key: "cards", label: "Flashcards", icon: CreditCard },
    { key: "quiz", label: "Smart Quiz", icon: Brain },
    { key: "chat", label: "Ask", icon: MessageSquare },
    { key: "sources", label: "Sources", icon: FileText },
  ];
  const canPlay = viewMode === "cards" || viewMode === "quiz";

  return (
    <div className="deckdetail-container w-full h-screen bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-100 flex flex-col overflow-hidden">
      <header className="w-full bg-white/95 backdrop-blur-sm shadow-lg shadow-blue-100  border-b border-gray-200 z-50">
        <div className="px-4 lg:px-8">
          <div className="flex justify-between items-center py-3 gap-3">
            <h1 className="font-bold text-gray-900 truncate">{deck.name}</h1>
            <div className="flex items-center space-x-2">
              {canPlay && (
                <ActionButton
                  icon={PlayIcon}
                  label={viewMode === "cards" ? "Play" : "Quiz"}
                  onClick={handlePlay}
                  variant={viewMode === "cards" ? "primary" : "quiz"}
                />
              )}
              <ActionButton icon={BarChart} label="Stats" onClick={() => setShowStats(true)} />
              <ActionButton icon={Share2} label="Share" onClick={() => setShowSharePopup((v) => !v)} />
              <ActionButton icon={Settings} label="Settings" onClick={() => setShowSettings((v) => !v)} />
            </div>
          </div>
        </div>
      </header>

      <nav className="bg-white shadow-sm border-b border-gray-200 z-40">
        <div className="px-4 lg:px-8 overflow-x-auto">
          <div className="flex min-w-max" role="tablist">
            {tabs.map((t) => (
              <TabButton
                key={t.key}
                label={t.label}
                icon={t.icon}
                active={viewMode === t.key}
                onClick={() => changeViewMode(t.key)}
              />
            ))}
          </div>
        </div>
      </nav>

      <main className="flex-1 overflow-y-auto px-4 lg:px-8 py-8">
        {viewMode === "summary" && <SummaryTab />}
        {viewMode === "cards" && <FlashcardView />}
        {viewMode === "quiz" && <SmartQuizView />}
        {viewMode === "chat" && <ChatTab key={deck.id} onOpenSources={() => changeViewMode("sources")} />}
        {viewMode === "sources" && <SourcesTab key={deck.id} />}
      </main>

      {showStats && (
        <StatsPopup deckId={deck.id} onClose={() => setShowStats(false)} />
      )}
      <SettingsModal
        isOpen={showSettings}
        onClose={setShowSettings}
        onRsetDue={resetDueDates}
        onDelete={handleDeleteDeck}
        onRename={handleRename}
      />
      <SharePopup
        showSharePopup={showSharePopup}
        setShowSharePopup={setShowSharePopup}
        copyLink={copyLink}
        shareLink={shareLink}
      />
    </div>
  );
}

function ActionButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  variant = "default",
}) {
  const variants = {
    default: "text-gray-600 hover:text-gray-800 hover:bg-gray-100",
    primary: "bg-emerald-500 hover:bg-emerald-600 animated-gradient text-white",
    quiz: "bg-gradient-to-r from-violet-700 to-violet-500 hover:from-indigo-900 hover:to-indigo-700 text-white",
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={label}
      className={`flex items-center p-2.5 rounded-xl transition ${variants[variant]
        } ${variant !== "default" ? "px-4 space-x-2" : ""} ${disabled ? "opacity-50 cursor-not-allowed" : ""
        }`}
    >
      <Icon className="w-7 h-7" />
      {variant !== "default" && (
        <span className="hidden sm:inline font-semibold text-xl">{label}</span>
      )}
    </button>
  );
}

function TabButton({ label, icon: Icon, active, onClick }) {
  return (
    <button
      onClick={onClick}
      role="tab"
      aria-selected={active}
      className={`flex items-center space-x-2 py-3 px-4 lg:px-6 border-b-3 transition font-medium ${active
        ? "border-blue-500 text-blue-600 bg-blue-100/50"
        : "border-transparent text-gray-500 hover:text-blue-500 hover:border-blue-200"
        }`}
    >
      <Icon className="w-5 h-5" />
      <span className="text-lg font-semibold whitespace-nowrap">{label}</span>
    </button>
  );
}

const SharePopup = ({
  showSharePopup,
  setShowSharePopup,
  copyLink,
  shareLink,
}) => {
  return (
    <>
      {showSharePopup && (
        <div className="fixed inset-0 flex items-center justify-center z-50 bg-black/50 backdrop-blur-sm ">
          <div className="bg-white p-6 rounded-xl shadow-xl text-black space-y-4 max-w-sm w-full ">
            <h2 className="text-xl font-bold">Share this Deck</h2>
            <p>Send this link to friends or colleagues:</p>
            <div className="flex items-center justify-between border rounded px-2 py-1">
              <span className="text-sm text-gray-800 truncate">
                {shareLink}
              </span>
              <button
                onClick={copyLink}
                className="ml-2 px-2 py-1 text-sm bg-blue-600 text-white rounded hover:bg-blue-700"
              >
                Copy
              </button>
            </div>
            <button
              onClick={() => setShowSharePopup(false)}
              className="mt-4 bg-blue-600 text-white px-4 py-2 rounded hover:bg-blue-700 w-full"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
};
function SettingsModal({
  isOpen,
  onClose,
  onRename,
  onRsetDue,
  onDelete,
}) {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50">
      <div className="bg-white p-6 rounded-lg shadow-xl text-black space-y-4 max-w-sm w-full">
        <h2 className="text-xl font-bold">Deck Settings</h2>
        <div className="flex flex-col gap-2">
          <button
            onClick={onRename}
            className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700"
          >
            Rename Deck
          </button>
          <button
            onClick={onRsetDue}
            className="px-4 py-2 bg-green-600 text-white rounded hover:bg-green-700"
          >
            Reset Due Dates
          </button>
          <button
            onClick={onDelete}
            className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700"
          >
            Delete Deck
          </button>
        </div>
        <button
          onClick={() => onClose(false)}
          className="mt-4 w-full bg-gray-200 px-4 py-2 rounded hover:bg-gray-300"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
