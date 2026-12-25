import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  MessageSquare,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { askTransitAssistant } from '../services/busApiClient.ts';
import type { AppLanguage } from '../shared/i18n.ts';
import type { GeminiTransitResponse, SearchHistoryItem } from '../shared/types.ts';
import {
  isSpeechSynthesisSupported,
  speakTelugu,
  stopSpeech,
} from '../utils/teluguSpeech.ts';
import {
  type VoiceSearchSession,
  isVoiceSearchSupported,
  startVoiceSearch,
} from '../utils/voiceSearch.ts';

interface GeminiTransitDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  lang?: AppLanguage;
  recentAiQueries: SearchHistoryItem[];
  onRecordAiSearch: (query: string, summary: string) => void;
}

interface ChatTurn {
  id: string;
  question: string;
  response?: GeminiTransitResponse;
  error?: string;
}

const SUGGESTED_QUESTIONS_EN = [
  'Which live buses are running near Maddilapalem or Dwaraka Bus Station right now?',
  'Which active buses connect RTC Complex to Simhachalam or Gajuwaka (28/28K)?',
  'Are there any APSRTC route delays on Beach Road (900K) or NH16 right now?',
  'Summarize current live Visakhapatnam APSRTC fleet coverage.',
];

const SUGGESTED_QUESTIONS_TE = [
  'మద్దిలపాలెం లేదా ద్వారకా బస్ స్టేషన్ దగ్గర ఇప్పుడు ఏ లైవ్ బస్సులు నడుస్తున్నాయి?',
  'RTC కాంప్లెక్స్ నుండి సింహాచలం లేదా గాజువాక (28/28K) కు ఏ బస్సులు అందుబాటులో ఉన్నాయి?',
  'బీచ్ రోడ్ (900K) లేదా NH16 పై ఏవైనా APSRTC ఆలస్యాలు ఉన్నాయా?',
  'ప్రస్తుత విశాఖపట్నం APSRTC లైవ్ బస్సుల స్థితిని సంగ్రహించండి.',
];

export function GeminiTransitDrawer({
  isOpen,
  onClose,
  lang = 'en',
  recentAiQueries,
  onRecordAiSearch,
}: GeminiTransitDrawerProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [speakingTurnId, setSpeakingTurnId] = useState<string | null>(null);
  const voiceSessionRef = useRef<VoiceSearchSession | null>(null);
  const micSupported = isVoiceSearchSupported();
  const speechSupported = isSpeechSynthesisSupported();

  useEffect(() => {
    if (!isOpen) {
      voiceSessionRef.current?.stop();
      voiceSessionRef.current = null;
      setIsListening(false);
      stopSpeech();
      setSpeakingTurnId(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      voiceSessionRef.current?.stop();
      voiceSessionRef.current = null;
      stopSpeech();
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const suggestedQuestions = lang === 'te' ? SUGGESTED_QUESTIONS_TE : SUGGESTED_QUESTIONS_EN;

  const handleCopyAnswer = async (turnId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(turnId);
      window.setTimeout(() => setCopiedId((prev) => (prev === turnId ? null : prev)), 1800);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  const handleToggleMic = () => {
    if (isListening) {
      voiceSessionRef.current?.stop();
      voiceSessionRef.current = null;
      setIsListening(false);
      return;
    }
    setIsListening(true);
    const session = startVoiceSearch({
      lang,
      onResult: (transcript) => {
        setQuestion((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
      },
      onError: () => {
        voiceSessionRef.current = null;
        setIsListening(false);
      },
      onEnd: () => {
        voiceSessionRef.current = null;
        setIsListening(false);
      },
    });
    if (!session) {
      setIsListening(false);
    } else {
      voiceSessionRef.current = session;
    }
  };

  const handleToggleSpeak = (turnId: string, text: string) => {
    if (speakingTurnId === turnId) {
      stopSpeech();
      setSpeakingTurnId(null);
      return;
    }
    setSpeakingTurnId(turnId);
    const ok = speakTelugu(text, {
      lang: lang === 'te' ? 'te-IN' : 'en-IN',
      onEnd: () => setSpeakingTurnId((prev) => (prev === turnId ? null : prev)),
      onError: () => setSpeakingTurnId((prev) => (prev === turnId ? null : prev)),
    });
    if (!ok) {
      setSpeakingTurnId(null);
    }
  };

  const submitQuestion = async (rawQuestion: string) => {
    const clean = rawQuestion.trim();
    if (!clean || loading) return;

    setLoading(true);
    setQuestion('');
    const turnId = `ai-${Date.now()}`;
    setTurns((prev) => [{ id: turnId, question: clean }, ...prev]);

    try {
      const response = await askTransitAssistant(clean);
      setTurns((prev) =>
        prev.map((t) => (t.id === turnId ? { ...t, response } : t))
      );
      onRecordAiSearch(clean, response.answer.slice(0, 140));
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Unable to reach transit assistant right now.';
      setTurns((prev) =>
        prev.map((t) => (t.id === turnId ? { ...t, error: msg } : t))
      );
    } finally {
      setLoading(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/55 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Vizag Transit Assistant"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white dark:bg-[#14181F] h-full shadow-2xl border-l border-slate-200 dark:border-slate-800 flex flex-col text-slate-900 dark:text-slate-100"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-red-600 text-white flex items-center justify-center shrink-0">
              <MessageSquare className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h2 className="font-display text-base font-bold text-slate-950 dark:text-white truncate">
                {lang === 'te' ? 'ట్రాన్సిట్ అసిస్టెంట్' : 'Transit Assistant'}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {lang === 'te'
                  ? 'లైవ్ విశాఖపట్నం APSRTC డేటా ఆధారంగా'
                  : 'Grounded on live Visakhapatnam APSRTC data'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {turns.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const text = turns
                      .map((turn, i) => {
                        const answer = turn.response?.answer ?? turn.error ?? 'Pending';
                        return `Q${i + 1}: ${turn.question}\nA${i + 1}: ${answer}`;
                      })
                      .join('\n\n---\n\n');
                    const blob = new Blob(
                      [`BUS_BRO Transit Assistant Summary\n${new Date().toLocaleString('en-IN')}\n\n${text}\n`],
                      { type: 'text/plain;charset=utf-8' }
                    );
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `busbro-assistant-${new Date().toISOString().slice(0, 10)}.txt`;
                    a.click();
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                  title={lang === 'te' ? 'చాట్ డౌన్‌లోడ్ చేయండి' : 'Export conversation (.txt)'}
                  aria-label={lang === 'te' ? 'చాట్ డౌన్‌లోడ్ చేయండి' : 'Export conversation'}
                  className="min-h-[36px] px-2 inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{lang === 'te' ? 'సేవ్' : 'Export'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopSpeech();
                    setSpeakingTurnId(null);
                    setTurns([]);
                  }}
                  title={lang === 'te' ? 'చాట్ క్లియర్ చేయండి' : 'Clear conversation'}
                  aria-label={lang === 'te' ? 'చాట్ క్లియర్ చేయండి' : 'Clear conversation'}
                  className="min-h-[36px] px-2.5 inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{lang === 'te' ? 'క్లియర్' : 'Clear'}</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Transit Assistant"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto busbro-scroll p-5 space-y-5">
          {/* Quick Suggested Prompts */}
          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {lang === 'te' ? 'లైవ్ వైజాగ్ బస్సుల గురించి అడగండి' : 'Ask about live Vizag buses'}
            </p>
            <div className="space-y-1.5">
              {suggestedQuestions.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={loading}
                  onClick={() => void submitQuestion(prompt)}
                  className="w-full text-left px-3 py-2.5 text-xs text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-900 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-900 dark:hover:text-red-200 border border-slate-200/80 dark:border-slate-800 rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>

          {/* Saved AI Search History */}
          {recentAiQueries.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                {lang === 'te' ? 'ఇటీవలి ప్రశ్నలు' : 'Recent Questions'}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {recentAiQueries.slice(0, 5).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={loading}
                    onClick={() => void submitQuestion(item.query)}
                    className="px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors truncate max-w-full cursor-pointer"
                    title={item.query}
                  >
                    {item.query}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Conversation Results */}
          {turns.length > 0 && (
            <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              {turns.map((turn) => (
                <article
                  key={turn.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
                >
                  <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-100 dark:border-slate-800 text-xs font-semibold text-slate-900 dark:text-white">
                    {turn.question}
                  </div>
                  <div className="p-3.5 text-xs leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-line">
                    {!turn.response && !turn.error && (
                      <span className="text-slate-500 dark:text-slate-400">
                        {lang === 'te'
                          ? 'లైవ్ విశాఖపట్నం APSRTC రూట్లు పరిశీలిస్తున్నాము...'
                          : 'Checking live Visakhapatnam APSRTC routes...'}
                      </span>
                    )}
                    {turn.error && (
                      <div className="text-red-700 dark:text-red-200 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-lg p-2.5 flex items-start justify-between gap-2">
                        <span className="min-w-0 flex-1">{turn.error}</span>
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => void submitQuestion(turn.question)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[10px] font-semibold text-red-700 dark:text-red-100 bg-white dark:bg-red-900/60 border border-red-200 dark:border-red-700 hover:bg-red-100 dark:hover:bg-red-900 rounded-md transition-colors disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>{lang === 'te' ? 'మళ్ళీ' : 'Retry'}</span>
                        </button>
                      </div>
                    )}
                    {turn.response && (
                      <>
                        <p>{turn.response.answer}</p>
                        <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                            {lang === 'te' ? 'లైవ్:' : 'Live context:'}{' '}
                            {turn.response.liveContextCount.vizagBuses}{' '}
                            {lang === 'te' ? 'బస్సులు' : 'Vizag buses'} ·{' '}
                            {turn.response.liveContextCount.activeRoutes}{' '}
                            {lang === 'te' ? 'రూట్లు' : 'active routes'}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {speechSupported && (
                              <button
                                type="button"
                                onClick={() => handleToggleSpeak(turn.id, turn.response!.answer)}
                                aria-label={
                                  speakingTurnId === turn.id
                                    ? lang === 'te'
                                      ? 'చదవడం ఆపండి'
                                      : 'Stop reading answer'
                                    : lang === 'te'
                                      ? 'జవాబు వినండి'
                                      : 'Read answer aloud'
                                }
                                className={`inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold rounded-md transition-colors cursor-pointer shrink-0 ${
                                  speakingTurnId === turn.id
                                    ? 'bg-red-600 text-white hover:bg-red-700'
                                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700'
                                }`}
                              >
                                {speakingTurnId === turn.id ? (
                                  <>
                                    <Square className="w-2.5 h-2.5 fill-current" />
                                    <span>{lang === 'te' ? 'ఆపు' : 'Stop'}</span>
                                  </>
                                ) : (
                                  <>
                                    <Volume2 className="w-3 h-3" />
                                    <span>{lang === 'te' ? 'వినండి' : 'Read'}</span>
                                  </>
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleCopyAnswer(turn.id, turn.response!.answer)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors cursor-pointer shrink-0"
                            >
                              {copiedId === turn.id ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-500" />
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    {lang === 'te' ? 'కాపీ అయింది' : 'Copied'}
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>{lang === 'te' ? 'కాపీ' : 'Copy'}</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>

        {/* Input Form */}
        <form
          onSubmit={handleFormSubmit}
          className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#11151B] flex items-center gap-2"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={
              isListening
                ? lang === 'te'
                  ? 'వింటున్నాము...'
                  : 'Listening...'
                : lang === 'te'
                  ? 'వైజాగ్ రూట్, స్టాప్ లేదా ఆలస్యం గురించి అడగండి...'
                  : 'Ask about a Vizag route, stop, or delay...'
            }
            maxLength={400}
            className="flex-1 min-w-0 h-11 px-3 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
          />
          {micSupported && (
            <button
              type="button"
              onClick={handleToggleMic}
              disabled={loading}
              aria-label={
                isListening
                  ? lang === 'te'
                    ? 'వాయిస్ ఇన్‌పుట్ ఆపండి'
                    : 'Stop voice input'
                  : lang === 'te'
                    ? 'వాయిస్ ద్వారా అడగండి'
                    : 'Ask with voice'
              }
              title={
                isListening
                  ? lang === 'te'
                    ? 'వాయిస్ ఆపండి'
                    : 'Stop listening'
                  : lang === 'te'
                    ? 'వాయిస్ ఇన్‌పుట్'
                    : 'Voice input'
              }
              className={`h-11 w-11 inline-flex items-center justify-center rounded-xl border transition-colors cursor-pointer shrink-0 disabled:opacity-50 ${
                isListening
                  ? 'bg-red-600 text-white border-red-600 animate-pulse'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
          )}
          <button
            type="submit"
            disabled={loading || !question.trim()}
            className="h-11 px-4 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-xl transition-colors cursor-pointer shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            {lang === 'te' ? 'అడుగు' : 'Ask'}
          </button>
        </form>
      </div>
    </div>
  );
}
