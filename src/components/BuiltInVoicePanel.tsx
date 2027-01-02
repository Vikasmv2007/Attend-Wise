import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  Mic,
  MicOff,
  Send,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/apiClient.ts';
import type {
  AcademicEvent,
  AttendanceRecord,
  PlannedAbsence,
  Subject,
  TimetableSlot,
  UserProfile,
} from '../types/attendwise.ts';

interface TranscriptEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

interface VoiceAskResponse {
  reply: string;
  navigateTo?: string | null;
  source?: 'gemini' | 'groq' | 'local';
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, unknown>;
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as SpeechRecognitionCtor) : null;
}

const ALLOWED_TABS = new Set([
  'dashboard',
  'calendar',
  'attendance',
  'absence',
  'productivity',
  'analytics',
  'settings',
]);

const QUICK_PROMPTS = [
  'What is my attendance?',
  "Today's classes",
  'What can I skip?',
  'Open calendar',
];

interface Props {
  open: boolean;
  onClose: () => void;
  todayDate: string;
  useFirestore: boolean;
  workspaceSnapshot: {
    profile: UserProfile;
    subjects: Subject[];
    timetableSlots: TimetableSlot[];
    academicEvents: AcademicEvent[];
    attendanceRecords: AttendanceRecord[];
    plannedAbsences: PlannedAbsence[];
  };
  onNavigateTab: (tab: string) => void;
  onCallStateChange?: (active: boolean) => void;
}

export function BuiltInVoicePanel({
  open,
  onClose,
  todayDate,
  useFirestore,
  workspaceSnapshot,
  onNavigateTab,
  onCallStateChange,
}: Props) {
  const { getToken } = useAuth();
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voiceOutputEnabled, setVoiceOutputEnabled] = useState(true);
  const [handsFree, setHandsFree] = useState(true);
  const [liveInterim, setLiveInterim] = useState('');
  const [typedInput, setTypedInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalBufferRef = useRef('');
  const openRef = useRef(open);
  const handsFreeRef = useRef(handsFree);
  const voiceOutputRef = useRef(voiceOutputEnabled);
  const transcriptRef = useRef(transcript);
  const thinkingRef = useRef(thinking);
  const endRef = useRef<HTMLDivElement | null>(null);
  const startListeningRef = useRef<() => void>(() => {});

  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    handsFreeRef.current = handsFree;
  }, [handsFree]);

  useEffect(() => {
    voiceOutputRef.current = voiceOutputEnabled;
  }, [voiceOutputEnabled]);

  useEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);

  useEffect(() => {
    thinkingRef.current = thinking;
  }, [thinking]);

  useEffect(() => {
    onCallStateChange?.(listening || thinking || speaking);
  }, [listening, thinking, speaking, onCallStateChange]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcript, liveInterim, thinking]);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  }, []);

  const stopListening = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore teardown errors
      }
    }
    finalBufferRef.current = '';
    setListening(false);
    setLiveInterim('');
  }, []);

  useEffect(() => {
    if (!open) {
      stopListening();
      stopSpeaking();
    }
  }, [open, stopListening, stopSpeaking]);

  useEffect(() => {
    return () => {
      stopListening();
      stopSpeaking();
    };
  }, [stopListening, stopSpeaking]);

  const speakText = useCallback(
    (text: string, onDone?: () => void) => {
      if (!voiceOutputRef.current || !ttsSupported || !text.trim()) {
        onDone?.();
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = 'en-IN';
        utterance.rate = 1.03;
        const voices = window.speechSynthesis.getVoices();
        const preferred =
          voices.find((v) => v.lang.toLowerCase().startsWith('en-in')) ||
          voices.find((v) => v.lang.toLowerCase().startsWith('en-'));
        if (preferred) {
          utterance.voice = preferred;
        }
        utterance.onstart = () => setSpeaking(true);
        utterance.onend = () => {
          setSpeaking(false);
          onDone?.();
        };
        utterance.onerror = () => {
          setSpeaking(false);
          onDone?.();
        };
        setSpeaking(true);
        window.speechSynthesis.speak(utterance);
      } catch {
        setSpeaking(false);
        onDone?.();
      }
    },
    [ttsSupported]
  );

  const askQuestion = useCallback(
    async (rawQuestion: string, fromVoice: boolean) => {
      const question = rawQuestion.trim();
      if (!question || thinkingRef.current) return;

      setErrorMsg(null);
      setLiveInterim('');
      stopListening();
      stopSpeaking();

      const historyPayload = transcriptRef.current.slice(-8).map((item) => ({
        role: item.role,
        text: item.text,
      }));

      setTranscript((prev) => [
        ...prev.slice(-39),
        { id: `u-${Date.now()}`, role: 'user', text: question },
      ]);
      setThinking(true);

      try {
        const res = await apiRequest<VoiceAskResponse>('/api/voice/ask', getToken, {
          method: 'POST',
          body: JSON.stringify({
            question,
            history: historyPayload,
            referenceDate: todayDate,
            ...(useFirestore ? { workspaceSnapshot } : {}),
          }),
        });

        const reply = (res.reply || '').trim() || "I didn't catch that. Try asking about your attendance or today's classes.";
        setTranscript((prev) => [
          ...prev.slice(-39),
          { id: `a-${Date.now()}`, role: 'assistant', text: reply },
        ]);

        if (res.navigateTo && ALLOWED_TABS.has(res.navigateTo)) {
          onNavigateTab(res.navigateTo);
        }

        speakText(reply, () => {
          if (fromVoice && handsFreeRef.current && openRef.current) {
            startListeningRef.current();
          }
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unable to reach voice assistant.';
        setErrorMsg(msg);
      } finally {
        setThinking(false);
      }
    },
    [getToken, todayDate, useFirestore, workspaceSnapshot, onNavigateTab, speakText, stopListening, stopSpeaking]
  );

  const startListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setErrorMsg('Your browser does not support voice input. You can type your question below.');
      return;
    }

    setErrorMsg(null);
    stopSpeaking();
    stopListening();

    const recognition = new Ctor();
    recognition.lang = 'en-IN';
    recognition.continuous = false;
    recognition.interimResults = true;
    finalBufferRef.current = '';
    recognitionRef.current = recognition;

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      if (recognitionRef.current !== recognition) return;
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const piece = res[0]?.transcript || '';
        if (res.isFinal) {
          finalText += piece;
        } else {
          interim += piece;
        }
      }
      if (finalText) {
        finalBufferRef.current = `${finalBufferRef.current} ${finalText}`.trim();
      }
      setLiveInterim(interim || finalBufferRef.current);
    };

    recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (recognitionRef.current !== recognition) return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setErrorMsg('Microphone permission was blocked. Allow mic access in your browser address bar and try again.');
        setHandsFree(false);
      } else if (event.error === 'audio-capture') {
        setErrorMsg('No microphone detected. Check your audio input or type your question below.');
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        setErrorMsg(`Voice input error (${event.error}). Try tapping Speak again.`);
      }
      setListening(false);
      setLiveInterim('');
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      const spoken = finalBufferRef.current.trim();
      finalBufferRef.current = '';
      recognitionRef.current = null;
      setListening(false);
      setLiveInterim('');
      if (spoken) {
        void askQuestion(spoken, true);
      }
    };

    try {
      recognition.start();
      setListening(true);
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setErrorMsg('Could not start the microphone. Try tapping Speak again.');
    }
  }, [askQuestion, stopListening, stopSpeaking]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  const handleToggleMic = () => {
    if (listening) {
      stopListening();
    } else if (speaking) {
      stopSpeaking();
      startListening();
    } else {
      startListening();
    }
  };

  const handleSubmitText = (e: FormEvent) => {
    e.preventDefault();
    const text = typedInput.trim();
    if (!text) return;
    setTypedInput('');
    void askQuestion(text, false);
  };

  if (!open) return null;

  const statusLabel = listening
    ? 'Listening…'
    : thinking
    ? 'Checking attendance…'
    : speaking
    ? 'Speaking…'
    : 'Ready · Built-in Voice';

  return (
    <div className="fixed bottom-4 right-4 z-50 w-[min(92vw,390px)] aw-card-3d shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
      {/* Header */}
      <div className="px-4 py-3 border-b border-rule bg-subtle/60 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              listening
                ? 'bg-safe animate-pulse'
                : speaking
                ? 'bg-accent animate-pulse'
                : thinking
                ? 'bg-warn animate-pulse'
                : 'bg-safe/70'
            }`}
          />
          <div className="min-w-0">
            <div className="text-xs font-bold text-ink truncate font-display">
              AttendWise Voice
            </div>
            <div className="text-[11px] text-muted truncate">{statusLabel}</div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {ttsSupported && (
            <button
              type="button"
              onClick={() => {
                if (voiceOutputEnabled) stopSpeaking();
                setVoiceOutputEnabled((v) => !v);
              }}
              aria-label={voiceOutputEnabled ? 'Mute spoken replies' : 'Unmute spoken replies'}
              title={voiceOutputEnabled ? 'Spoken replies on' : 'Spoken replies muted'}
              className="p-1.5 text-muted hover:text-ink rounded"
            >
              {voiceOutputEnabled ? (
                <Volume2 className="w-4 h-4 text-accent" />
              ) : (
                <VolumeX className="w-4 h-4" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close voice panel"
            className="p-1 text-muted hover:text-ink rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-4 space-y-3 overflow-y-auto flex-1">
        {!speechSupported && (
          <div className="p-2.5 rounded-lg bg-warn-soft border border-warn/30 text-[11px] text-ink/90 flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-warn" />
            <span>
              Voice input works best in Chrome or Edge. You can still type questions below and hear spoken answers.
            </span>
          </div>
        )}

        {errorMsg && (
          <div className="p-2.5 rounded-lg bg-crit-soft border border-crit/30 text-xs text-crit flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{errorMsg}</span>
          </div>
        )}

        {/* Transcript */}
        <div className="rounded-lg border border-rule bg-surface/70 p-3 min-h-[140px] max-h-[250px] overflow-y-auto space-y-2 text-xs">
          {transcript.length === 0 && !liveInterim && !thinking ? (
            <div className="space-y-2.5">
              <p className="text-muted leading-relaxed">
                Ask about your attendance, today&apos;s classes, safe skips, or say &ldquo;open calendar&rdquo;.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void askQuestion(q, false)}
                    className="px-2.5 py-1 text-[11px] font-medium bg-subtle hover:bg-accent-soft border border-rule rounded-md text-ink transition-colors"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {transcript.map((item) => (
                <div
                  key={item.id}
                  className={`flex ${item.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] px-2.5 py-1.5 rounded-lg leading-relaxed ${
                      item.role === 'user'
                        ? 'bg-accent text-accent-ink'
                        : 'bg-subtle text-ink border border-rule'
                    }`}
                  >
                    {item.text}
                  </div>
                </div>
              ))}
              {liveInterim && (
                <div className="flex justify-end">
                  <div className="max-w-[85%] px-2.5 py-1.5 rounded-lg bg-accent-soft text-ink/80 italic">
                    {liveInterim}
                  </div>
                </div>
              )}
              {thinking && (
                <div className="flex justify-start">
                  <div className="px-2.5 py-1.5 rounded-lg bg-subtle border border-rule text-muted inline-flex items-center gap-1.5">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Thinking…
                  </div>
                </div>
              )}
            </>
          )}
          <div ref={endRef} />
        </div>

        {/* Typed fallback input */}
        <form onSubmit={handleSubmitText} className="flex items-center gap-1.5">
          <input
            type="text"
            value={typedInput}
            onChange={(e) => setTypedInput(e.target.value)}
            placeholder="Or type a question…"
            maxLength={600}
            className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-md border border-rule bg-surface text-ink placeholder:text-muted focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <button
            type="submit"
            disabled={!typedInput.trim() || thinking}
            aria-label="Send question"
            className="px-2.5 py-1.5 text-xs rounded-md bg-subtle border border-rule text-ink hover:bg-accent-soft disabled:opacity-40"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>
      </div>

      {/* Footer controls */}
      <div className="px-4 py-3 border-t border-rule bg-subtle/40 flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={thinking || !speechSupported}
          onClick={handleToggleMic}
          className={`flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 ${
            listening
              ? 'bg-crit text-white hover:opacity-90'
              : 'aw-btn-3d'
          }`}
        >
          {listening ? (
            <>
              <MicOff className="w-3.5 h-3.5" />
              Stop Listening
            </>
          ) : (
            <>
              <Mic className="w-3.5 h-3.5" />
              {speaking ? 'Interrupt & Speak' : 'Tap to Speak'}
            </>
          )}
        </button>

        {speaking && (
          <button
            type="button"
            onClick={stopSpeaking}
            aria-label="Stop speaking"
            className="px-3 py-2 text-xs font-semibold rounded-lg bg-surface border border-rule text-ink hover:bg-subtle inline-flex items-center gap-1"
          >
            <Square className="w-3 h-3 fill-current" />
            Stop
          </button>
        )}

        {speechSupported && (
          <label className="inline-flex items-center gap-1.5 text-[11px] text-muted select-none cursor-pointer pl-1">
            <input
              type="checkbox"
              checked={handsFree}
              onChange={(e) => setHandsFree(e.target.checked)}
              className="accent-accent"
            />
            Auto
          </label>
        )}
      </div>
    </div>
  );
}
