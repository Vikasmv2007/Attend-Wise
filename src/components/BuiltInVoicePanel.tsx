import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  Mic,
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
  transcript?: string;
  navigateTo?: string | null;
  source?: 'gemini' | 'groq' | 'local';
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

function pickSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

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
  const [recording, setRecording] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [voiceOutputEnabled, setVoiceOutputEnabled] = useState(true);
  const [handsFree, setHandsFree] = useState(true);
  const [typedInput, setTypedInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterTimerRef = useRef<number | null>(null);
  const maxRecordTimerRef = useRef<number | null>(null);
  const cancelSendRef = useRef(false);

  const openRef = useRef(open);
  const handsFreeRef = useRef(handsFree);
  const voiceOutputRef = useRef(voiceOutputEnabled);
  const transcriptRef = useRef(transcript);
  const thinkingRef = useRef(thinking);
  const endRef = useRef<HTMLDivElement | null>(null);
  const startRecordingRef = useRef<() => Promise<void>>(async () => {});

  const micSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';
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
    onCallStateChange?.(recording || thinking || speaking);
  }, [recording, thinking, speaking, onCallStateChange]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcript, thinking]);

  const clearTimersAndMeter = useCallback(() => {
    if (meterTimerRef.current !== null) {
      window.clearInterval(meterTimerRef.current);
      meterTimerRef.current = null;
    }
    if (maxRecordTimerRef.current !== null) {
      window.clearTimeout(maxRecordTimerRef.current);
      maxRecordTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setMicLevel(0);
  }, []);

  const releaseStream = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  }, []);

  const stopRecording = useCallback(
    (discardAudio: boolean) => {
      cancelSendRef.current = discardAudio;
      clearTimersAndMeter();
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          releaseStream();
          setRecording(false);
        }
      } else {
        mediaRecorderRef.current = null;
        releaseStream();
        setRecording(false);
      }
    },
    [clearTimersAndMeter, releaseStream]
  );

  useEffect(() => {
    if (!open) {
      stopRecording(true);
      stopSpeaking();
    }
  }, [open, stopRecording, stopSpeaking]);

  useEffect(() => {
    return () => {
      stopRecording(true);
      stopSpeaking();
    };
  }, [stopRecording, stopSpeaking]);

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
        if (preferred) utterance.voice = preferred;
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

  const sendToAssistant = useCallback(
    async (payload: { question?: string; audioBase64?: string; audioMimeType?: string }, fromVoice: boolean) => {
      if (thinkingRef.current) return;
      setErrorMsg(null);
      stopSpeaking();

      const historyPayload = transcriptRef.current.slice(-8).map((item) => ({
        role: item.role,
        text: item.text,
      }));

      const placeholderId = `u-${Date.now()}`;
      if (payload.question) {
        setTranscript((prev) => [
          ...prev.slice(-39),
          { id: placeholderId, role: 'user', text: payload.question! },
        ]);
      } else {
        setTranscript((prev) => [
          ...prev.slice(-39),
          { id: placeholderId, role: 'user', text: '🎤 Voice question…' },
        ]);
      }
      setThinking(true);

      try {
        const res = await apiRequest<VoiceAskResponse>('/api/voice/ask', getToken, {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            history: historyPayload,
            referenceDate: todayDate,
            ...(useFirestore ? { workspaceSnapshot } : {}),
          }),
        });

        if (!payload.question) {
          const spokenText = (res.transcript || '').trim();
          setTranscript((prev) =>
            prev.map((entry) =>
              entry.id === placeholderId
                ? { ...entry, text: spokenText || '🎤 (Audio message)' }
                : entry
            )
          );
        }

        const reply =
          (res.reply || '').trim() ||
          "I didn't catch that. Try asking about your attendance or today's classes.";
        setTranscript((prev) => [
          ...prev.slice(-39),
          { id: `a-${Date.now()}`, role: 'assistant', text: reply },
        ]);

        if (res.navigateTo && ALLOWED_TABS.has(res.navigateTo)) {
          onNavigateTab(res.navigateTo);
        }

        speakText(reply, () => {
          if (fromVoice && handsFreeRef.current && openRef.current && res.transcript) {
            void startRecordingRef.current();
          }
        });
      } catch (err: unknown) {
        if (!payload.question) {
          setTranscript((prev) => prev.filter((entry) => entry.id !== placeholderId));
        }
        const msg = err instanceof Error ? err.message : 'Unable to reach voice assistant.';
        setErrorMsg(msg);
      } finally {
        setThinking(false);
      }
    },
    [getToken, todayDate, useFirestore, workspaceSnapshot, onNavigateTab, speakText, stopSpeaking]
  );

  const startRecording = useCallback(async () => {
    if (!micSupported) {
      setErrorMsg('Microphone recording is not supported in this browser. Type your question below.');
      return;
    }

    setErrorMsg(null);
    stopSpeaking();
    stopRecording(true);
    cancelSendRef.current = false;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err: unknown) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setErrorMsg('Microphone permission was blocked. Allow mic access in your browser address bar and try again.');
        setHandsFree(false);
      } else if (name === 'NotFoundError') {
        setErrorMsg('No microphone detected. Check your audio input or type your question below.');
      } else {
        setErrorMsg('Could not access your microphone. You can also type your question below.');
      }
      return;
    }

    streamRef.current = stream;
    chunksRef.current = [];

    const preferredMime = pickSupportedAudioMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    } catch {
      recorder = new MediaRecorder(stream);
    }

    mediaRecorderRef.current = recorder;

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        chunksRef.current.push(ev.data);
      }
    };

    recorder.onstop = async () => {
      clearTimersAndMeter();
      const recordedChunks = chunksRef.current;
      chunksRef.current = [];
      const rawMimeRaw = (recorder.mimeType || preferredMime || 'audio/webm').split(';')[0].trim().toLowerCase();
      const rawMime =
        rawMimeRaw === 'audio/x-m4a' || rawMimeRaw === 'audio/m4a'
          ? 'audio/mp4'
          : rawMimeRaw === 'video/webm'
          ? 'audio/webm'
          : rawMimeRaw || 'audio/webm';
      mediaRecorderRef.current = null;
      releaseStream();
      setRecording(false);

      if (cancelSendRef.current || !openRef.current) {
        cancelSendRef.current = false;
        return;
      }

      const blob = new Blob(recordedChunks, { type: rawMime });
      if (blob.size < 800) {
        setErrorMsg('Recording was too short. Tap Speak and ask your question clearly.');
        return;
      }

      try {
        const audioBase64 = await blobToBase64(blob);
        await sendToAssistant(
          {
            audioBase64,
            audioMimeType: rawMime,
          },
          true
        );
      } catch {
        setErrorMsg('Could not process your recording. Please try again or type below.');
      }
    };

    recorder.start(250);
    setRecording(true);

    // Volume meter + simple silence auto-stop (triggers once user speaks, then stays quiet ~1.4s)
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        let heardSpeech = false;
        let lastLoudTs = Date.now();
        const startedAt = Date.now();

        meterTimerRef.current = window.setInterval(() => {
          analyser.getByteTimeDomainData(data);
          let sumSq = 0;
          for (let i = 0; i < data.length; i++) {
            const norm = (data[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / data.length);
          const scaled = Math.min(1, rms * 6);
          setMicLevel(scaled);

          const now = Date.now();
          if (rms > 0.035) {
            heardSpeech = true;
            lastLoudTs = now;
          } else if (heardSpeech && now - lastLoudTs > 1400) {
            stopRecording(false);
          } else if (!heardSpeech && now - startedAt > 8000) {
            stopRecording(true);
            setErrorMsg('No speech detected. Tap Speak when ready to ask a question.');
          }
        }, 120);
      }
    } catch {
      // Metering is optional; user can always tap Stop & Send
    }

    // Hard safety cap of 25 seconds per question
    maxRecordTimerRef.current = window.setTimeout(() => {
      stopRecording(false);
    }, 25000);
  }, [micSupported, stopSpeaking, stopRecording, clearTimersAndMeter, releaseStream, sendToAssistant]);

  useEffect(() => {
    startRecordingRef.current = startRecording;
  }, [startRecording]);

  const handleToggleMic = () => {
    if (recording) {
      stopRecording(false);
    } else if (speaking) {
      stopSpeaking();
      void startRecording();
    } else {
      void startRecording();
    }
  };

  const handleSubmitText = (e: FormEvent) => {
    e.preventDefault();
    const text = typedInput.trim();
    if (!text) return;
    setTypedInput('');
    void sendToAssistant({ question: text }, false);
  };

  if (!open) return null;

  const statusLabel = recording
    ? 'Listening… (stops when you pause)'
    : thinking
    ? 'Understanding & checking attendance…'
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
              recording
                ? 'bg-crit animate-pulse'
                : speaking
                ? 'bg-accent animate-pulse'
                : thinking
                ? 'bg-warn animate-pulse'
                : 'bg-safe'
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
        {recording && (
          <div className="space-y-1">
            <div className="h-1.5 w-full rounded-full bg-subtle overflow-hidden border border-rule">
              <div
                className="h-full bg-safe transition-all duration-100"
                style={{ width: `${Math.max(6, Math.round(micLevel * 100))}%` }}
              />
            </div>
            <div className="text-[10px] text-muted flex justify-between">
              <span>Recording microphone directly</span>
              <span>Tap Stop &amp; Send anytime</span>
            </div>
          </div>
        )}

        {!micSupported && (
          <div className="p-2.5 rounded-lg bg-warn-soft border border-warn/30 text-[11px] text-ink/90 flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-warn" />
            <span>
              Microphone recording isn&apos;t available in this browser. Type your question below instead.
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
          {transcript.length === 0 && !thinking ? (
            <div className="space-y-2.5">
              <p className="text-muted leading-relaxed">
                Ask about your attendance, today&apos;s classes, safe skips, or say &ldquo;open calendar&rdquo;.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void sendToAssistant({ question: q }, false)}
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
              {thinking && (
                <div className="flex justify-start">
                  <div className="px-2.5 py-1.5 rounded-lg bg-subtle border border-rule text-muted inline-flex items-center gap-1.5">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Processing…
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
          disabled={thinking || !micSupported}
          onClick={handleToggleMic}
          className={`flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 ${
            recording ? 'bg-crit text-white hover:opacity-90' : 'aw-btn-3d'
          }`}
        >
          {recording ? (
            <>
              <Square className="w-3 h-3 fill-current" />
              Stop &amp; Send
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

        {micSupported && (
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
