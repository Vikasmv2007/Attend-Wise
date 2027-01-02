import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BotOutputData,
  Participant,
  PipecatClient,
  RTVIEvent,
  RTVIMessage,
  TranscriptData,
  TransportState,
  UICommandData,
  UserInputData,
} from '@pipecat-ai/client-js';
import { createVoqalizeTransport } from '@voqalize/client-transport';
import {
  AlertCircle,
  Loader2,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Volume2,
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

interface VoiceStatusResponse {
  configured: boolean;
  cortexConfigured: boolean;
  missing: string[];
}

interface TranscriptEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

interface VoqalizeConnectParams {
  webrtc_request_params?: {
    endpoint?: string;
    headers?: HeadersInit;
    [key: string]: unknown;
  };
  webrtcRequestParams?: {
    endpoint?: string;
    headers?: HeadersInit;
    [key: string]: unknown;
  };
  [key: string]: unknown;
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

function withRealHeaders(params: VoqalizeConnectParams): VoqalizeConnectParams {
  if (!params || typeof params !== 'object') {
    return params;
  }
  const next: VoqalizeConnectParams = { ...params };
  if (params.webrtc_request_params) {
    next.webrtc_request_params = {
      ...params.webrtc_request_params,
      headers: new Headers(params.webrtc_request_params.headers),
    };
  }
  if (params.webrtcRequestParams) {
    next.webrtcRequestParams = {
      ...params.webrtcRequestParams,
      headers: new Headers(params.webrtcRequestParams.headers),
    };
  }
  return next;
}

function formatVoqalizeCallError(raw: string): string {
  const text = raw.trim();
  const lower = text.toLowerCase();
  if (lower.includes('no agent available') || lower.includes('code=1013')) {
    return 'No voice brain is connected to this Voqalize agent yet. In app.voqalize.com, switch AttendWise from Cortex to Hosted and publish it (or run python voqalize/brain.py locally).';
  }
  return text || 'Unable to connect to Voqalize voice agent.';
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

export function VoqalizeVoicePanel({
  open,
  onClose,
  todayDate,
  useFirestore,
  workspaceSnapshot,
  onNavigateTab,
  onCallStateChange,
}: Props) {
  const { getToken } = useAuth();
  const [statusLoading, setStatusLoading] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatusResponse | null>(null);
  const [transportState, setTransportState] = useState<TransportState | 'idle'>('idle');
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState(false);
  const [micEnabled, setMicEnabled] = useState(true);
  const [botSpeaking, setBotSpeaking] = useState(false);
  const [userSpeaking, setUserSpeaking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [liveUserInterim, setLiveUserInterim] = useState('');

  const clientRef = useRef<PipecatClient | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onCallStateChange?.(connected || connecting);
  }, [connected, connecting, onCallStateChange]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcript, liveUserInterim]);

  const checkVoiceStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await apiRequest<VoiceStatusResponse>('/api/voice/status', getToken);
      setVoiceStatus(res);
    } catch {
      setVoiceStatus(null);
    } finally {
      setStatusLoading(false);
    }
  }, [getToken]);

  const prevOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (justOpened) {
      if (!connected && !connecting) {
        setErrorMsg(null);
      }
      void checkVoiceStatus();
    }
  }, [open, checkVoiceStatus, connected, connecting]);

  const appendTranscript = useCallback((role: 'user' | 'assistant', rawText: string) => {
    const text = rawText.trim();
    if (!text) return;
    setTranscript((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.role === role && role === 'assistant') {
        if (last.text.endsWith(text)) return prev;
        const needsSpace = last.text && !/[\s\n]$/.test(last.text) && !/^[,.;:!?]/.test(text);
        const merged = [...prev];
        merged[merged.length - 1] = {
          ...last,
          text: `${last.text}${needsSpace ? ' ' : ''}${text}`,
        };
        return merged.slice(-40);
      }
      if (last && last.role === role && last.text === text) {
        return prev;
      }
      return [
        ...prev.slice(-39),
        { id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, role, text },
      ];
    });
  }, []);

  const cleanupClient = useCallback(async () => {
    const client = clientRef.current;
    clientRef.current = null;
    if (client) {
      try {
        await client.disconnect();
      } catch {
        // Ignore errors during teardown
      }
    }
    if (audioRef.current) {
      audioRef.current.srcObject = null;
    }
    setConnected(false);
    setConnecting(false);
    setBotSpeaking(false);
    setUserSpeaking(false);
    setLiveUserInterim('');
    setTransportState('idle');
  }, []);

  useEffect(() => {
    return () => {
      void cleanupClient();
    };
  }, [cleanupClient]);

  const handleStartCall = async () => {
    setErrorMsg(null);
    setTranscript([]);
    setLiveUserInterim('');
    setConnecting(true);

    try {
      const params = await apiRequest<VoqalizeConnectParams>('/api/voice/start', getToken, {
        method: 'POST',
        body: JSON.stringify({
          referenceDate: todayDate,
          ...(useFirestore ? { workspaceSnapshot } : {}),
        }),
      });

      const transport = createVoqalizeTransport();
      const client = new PipecatClient({
        transport,
        enableMic: true,
      });
      clientRef.current = client;

      client.on(RTVIEvent.TransportStateChanged, (state: TransportState) => {
        if (clientRef.current !== client) return;
        setTransportState(state);
        if (state === 'ready' || state === 'connected') {
          setConnected(true);
          setConnecting(false);
        } else if (state === 'disconnected' || state === 'error') {
          setConnected(false);
          setConnecting(false);
        }
      });

      client.on(RTVIEvent.Connected, () => {
        if (clientRef.current !== client) return;
        setConnected(true);
        setConnecting(false);
        setMicEnabled(client.isMicEnabled);
      });

      client.on(RTVIEvent.Disconnected, () => {
        if (clientRef.current !== client) return;
        setConnected(false);
        setConnecting(false);
        setBotSpeaking(false);
        setUserSpeaking(false);
        setLiveUserInterim('');
      });

      client.on(RTVIEvent.BotReady, () => {
        if (clientRef.current !== client) return;
        setConnected(true);
        setConnecting(false);
      });

      client.on(RTVIEvent.BotStartedSpeaking, () => {
        if (clientRef.current !== client) return;
        setBotSpeaking(true);
      });
      client.on(RTVIEvent.BotStoppedSpeaking, () => {
        if (clientRef.current !== client) return;
        setBotSpeaking(false);
      });
      client.on(RTVIEvent.UserStartedSpeaking, () => {
        if (clientRef.current !== client) return;
        setUserSpeaking(true);
      });
      client.on(RTVIEvent.UserStoppedSpeaking, () => {
        if (clientRef.current !== client) return;
        setUserSpeaking(false);
      });

      client.on(RTVIEvent.UserInput, (data: UserInputData) => {
        if (clientRef.current !== client) return;
        if (data?.text && data.input_type !== 'backchannel') {
          setLiveUserInterim('');
          appendTranscript('user', data.text);
        }
      });

      client.on(RTVIEvent.UserTranscript, (data: TranscriptData) => {
        if (clientRef.current !== client) return;
        if (!data?.text) return;
        if (!data.final) {
          setLiveUserInterim(data.text);
        } else {
          setLiveUserInterim('');
        }
      });

      client.on(RTVIEvent.BotOutput, (data: BotOutputData) => {
        if (clientRef.current !== client) return;
        if (data?.text) {
          appendTranscript('assistant', data.text);
        }
      });

      client.on(RTVIEvent.TrackStarted, (track: MediaStreamTrack, participant?: Participant) => {
        if (clientRef.current !== client) return;
        if (track.kind === 'audio' && (!participant || !participant.local) && audioRef.current) {
          const stream = new MediaStream([track]);
          audioRef.current.srcObject = stream;
          void audioRef.current.play().catch(() => {
            // Browser autoplay policy handled via user click starting the call
          });
        }
      });

      client.on(RTVIEvent.UICommand, (data: UICommandData) => {
        if (clientRef.current !== client) return;
        if (
          (data?.command === 'navigate' || data?.command === 'navigate_tab') &&
          data.payload &&
          typeof data.payload === 'object'
        ) {
          const tab = (data.payload as Record<string, unknown>).tab;
          if (typeof tab === 'string' && ALLOWED_TABS.has(tab)) {
            onNavigateTab(tab);
          }
        }
      });

      client.on(RTVIEvent.Error, (message: RTVIMessage) => {
        if (clientRef.current !== client) return;
        const data = (message?.data && typeof message.data === 'object'
          ? message.data
          : {}) as Record<string, unknown>;
        const rawErr =
          typeof data.error === 'string' && data.error
            ? data.error
            : typeof data.message === 'string' && data.message
            ? data.message
            : '';
        if (rawErr) {
          setErrorMsg(formatVoqalizeCallError(rawErr));
        }
        if (data.fatal === true) {
          // PipecatClient itself calls disconnect() immediately after emitting fatal RTVIEvent.Error;
          // reset local UI state here without triggering a duplicate disconnect call.
          clientRef.current = null;
          if (audioRef.current) {
            audioRef.current.srcObject = null;
          }
          setConnected(false);
          setConnecting(false);
          setBotSpeaking(false);
          setUserSpeaking(false);
          setLiveUserInterim('');
          setTransportState('idle');
        }
      });

      // Keep withRealHeaders: @voqalize/client-transport expects a real Headers instance
      await client.connect(withRealHeaders(params) as Parameters<PipecatClient['connect']>[0]);
      setMicEnabled(client.isMicEnabled);
    } catch (err: unknown) {
      await cleanupClient();
      setErrorMsg(
        formatVoqalizeCallError(
          err instanceof Error ? err.message : 'Unable to connect to Voqalize voice agent.'
        )
      );
    }
  };

  const handleToggleMic = () => {
    const client = clientRef.current;
    if (!client) return;
    const next = !micEnabled;
    client.enableMic(next);
    setMicEnabled(next);
  };

  const handleHangUp = async () => {
    setErrorMsg(null);
    await cleanupClient();
  };

  if (!open) {
    return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
  }

  return (
    <>
      <audio ref={audioRef} autoPlay playsInline className="hidden" />
      <div className="fixed bottom-4 right-4 z-50 w-[min(92vw,380px)] aw-card-3d shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
        {/* Header */}
        <div className="px-4 py-3 border-b border-rule bg-subtle/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                connected
                  ? botSpeaking
                    ? 'bg-accent animate-pulse'
                    : userSpeaking
                    ? 'bg-safe animate-pulse'
                    : 'bg-safe'
                  : connecting
                  ? 'bg-warn animate-pulse'
                  : 'bg-muted/50'
              }`}
            />
            <div className="min-w-0">
              <div className="text-xs font-bold text-ink truncate font-display">
                AttendWise Voice (Voqalize)
              </div>
              <div className="text-[11px] text-muted truncate">
                {connected
                  ? botSpeaking
                    ? 'Speaking…'
                    : userSpeaking
                    ? 'Listening…'
                    : 'Connected · Ask about attendance'
                  : connecting
                  ? `Connecting (${transportState})…`
                  : 'Ready to call'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close voice panel"
            className="p-1 text-muted hover:text-ink rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          {statusLoading && !voiceStatus && (
            <div className="flex items-center gap-2 text-xs text-muted py-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Checking voice agent configuration…
            </div>
          )}

          {voiceStatus && !voiceStatus.configured && (
            <div className="p-3 rounded-lg bg-warn-soft border border-warn/35 text-xs space-y-2">
              <div className="font-semibold text-warn flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                Connect your Voqalize agent
              </div>
              <p className="text-ink/85 leading-relaxed">
                Add these server-side secrets in your environment (never in frontend code):
              </p>
              <ul className="space-y-1 font-mono text-[11px] text-ink">
                {voiceStatus.missing.map((key) => (
                  <li key={key}>• {key}</li>
                ))}
              </ul>
              <p className="text-[11px] text-muted leading-relaxed">
                Create an agent at app.voqalize.com, copy its Agent ID and secret{' '}
                <span className="font-mono">sk_</span> key, and set them in Settings → Secrets (or{' '}
                <span className="font-mono">.env</span> locally). For a self-hosted brain, also run{' '}
                <span className="font-mono">python voqalize/brain.py</span>.
              </p>
              <button
                type="button"
                onClick={checkVoiceStatus}
                className="px-2.5 py-1 text-[11px] font-medium bg-surface border border-rule rounded hover:bg-subtle text-ink"
              >
                Re-check setup
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-lg bg-crit-soft border border-crit/30 text-xs text-crit flex items-start gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{errorMsg}</span>
            </div>
          )}

          {/* Transcript */}
          <div className="rounded-lg border border-rule bg-surface/70 p-3 min-h-[140px] max-h-[260px] overflow-y-auto space-y-2 text-xs">
            {transcript.length === 0 && !liveUserInterim ? (
              <p className="text-muted leading-relaxed">
                {connected
                  ? 'Connected. Try asking: "What is my attendance right now?" or "What classes do I have today?"'
                  : 'Start a voice call to ask about your attendance, safe skips, and today\'s classes hands-free.'}
              </p>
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
                {liveUserInterim && (
                  <div className="flex justify-end">
                    <div className="max-w-[85%] px-2.5 py-1.5 rounded-lg bg-accent-soft text-ink/80 italic">
                      {liveUserInterim}
                    </div>
                  </div>
                )}
              </>
            )}
            <div ref={transcriptEndRef} />
          </div>

          {connected && (
            <div className="flex items-center gap-2 text-[11px] text-muted">
              <Volume2 className={`w-3.5 h-3.5 ${botSpeaking ? 'text-accent' : 'text-muted'}`} />
              <span>Audio plays directly over WebRTC. Recording is off for this session.</span>
            </div>
          )}
        </div>

        {/* Controls */}
        <div className="px-4 py-3 border-t border-rule bg-subtle/40 flex items-center justify-between gap-2">
          {!connected && !connecting ? (
            <button
              type="button"
              disabled={voiceStatus !== null && !voiceStatus.configured}
              onClick={handleStartCall}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold aw-btn-3d disabled:opacity-50"
            >
              <PhoneCall className="w-3.5 h-3.5" />
              Start Voice Call
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={!connected}
                onClick={handleToggleMic}
                className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors disabled:opacity-50 ${
                  micEnabled
                    ? 'bg-surface border-rule text-ink hover:bg-subtle'
                    : 'bg-warn-soft border-warn/40 text-warn'
                }`}
              >
                {micEnabled ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                {micEnabled ? 'Mute' : 'Unmute'}
              </button>
              <button
                type="button"
                onClick={handleHangUp}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-crit text-white hover:opacity-90 transition-opacity"
              >
                <PhoneOff className="w-3.5 h-3.5" />
                {connecting ? 'Cancel' : 'End Call'}
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}
