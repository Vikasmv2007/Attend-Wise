import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bell,
  BookOpen,
  Calendar,
  CalendarOff,
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Home,
  LayoutDashboard,
  Loader2,
  LogOut,
  Mail,
  MapPin,
  Menu,
  RefreshCw,
  Rocket,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import heroStudyImg from './assets/images/landing_study_desk_1796314211140.jpg';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { apiRequest } from './lib/apiClient.ts';
import {
  batchCreateFirestoreAcademicEvents,
  batchCreateFirestorePlannedAbsences,
  bootstrapFirestoreWorkspace,
  createFirestoreAcademicEvent,
  createFirestorePlannedAbsence,
  createFirestoreProductivityEvent,
  createFirestoreSubject,
  createFirestoreTimetableSlot,
  deleteFirestoreAcademicEvent,
  deleteFirestoreAttendanceRecord,
  deleteFirestorePlannedAbsence,
  deleteFirestoreProductivityEvent,
  deleteFirestoreSubject,
  deleteFirestoreTimetableSlot,
  updateFirestorePlannedAbsence,
  updateFirestoreProductivityEvent,
  updateFirestoreProfile,
  updateFirestoreSubject,
  upsertFirestoreAttendanceRecord,
} from './lib/firestoreWorkspace.ts';
import {
  computeOverallSummary,
  computeSubjectForecasts,
  EngineInput,
  generateNotifications,
  getEffectiveSessionsForDate,
  getLocalTodayISO,
} from './lib/attendanceEngine.ts';
import {
  computeDistanceMeters,
  CoordinatesResult,
  findActiveClassWindow,
  LocationPromptState,
  requestBrowserCoordinates,
} from './lib/geolocation.ts';
import {
  AcademicEvent,
  AttendanceRecord,
  CalendarSessionInstance,
  DEFAULT_LOCATION_SETTINGS,
  DEFAULT_NOTIFICATION_PREFS,
  PlannedAbsence,
  ProductivityEvent,
  SemesterArchive,
  Subject,
  TimetableSlot,
  UserProfile,
} from './types/attendwise.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { OnboardingWizard } from './components/OnboardingWizard.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { CalendarView } from './components/CalendarView.tsx';
import { AttendanceView } from './components/AttendanceView.tsx';
import { AbsencePlannerView } from './components/AbsencePlannerView.tsx';
import {
  EmailSyncAnalysisPayload,
  GoogleCalendarSyncRequest,
  ProductivityView,
  ProposedScheduleFixItem,
} from './components/ProductivityView.tsx';
import { AnalyticsView } from './components/AnalyticsView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { ThemeToggle } from './components/ThemeToggle.tsx';
import {
  buildGoogleCalendarTemplateUrl,
  createGoogleCalendarEvent,
  GoogleCalendarAuthError,
  GoogleCalendarEventItem,
  listGoogleCalendarEvents,
  updateGoogleCalendarEvent,
} from './lib/googleCalendar.ts';
import {
  fetchRecentScheduleEmails,
  GmailAuthError,
  parsePastedEmailsToItems,
} from './lib/gmail.ts';

type NavTab =
  | 'dashboard'
  | 'calendar'
  | 'attendance'
  | 'absence'
  | 'productivity'
  | 'analytics'
  | 'settings';

interface WorkspacePayload {
  profile: UserProfile;
  subjects: Subject[];
  timetableSlots: TimetableSlot[];
  academicEvents: AcademicEvent[];
  attendanceRecords: AttendanceRecord[];
  plannedAbsences: PlannedAbsence[];
  productivityEvents: ProductivityEvent[];
  semesterArchives: SemesterArchive[];
}

interface AgentClientMutation {
  type: 'create_productivity_block' | 'create_planned_absence' | 'update_subject_credits';
  syncToGoogleCalendar?: boolean;
  payload?: Record<string, unknown>;
  subjectId?: number;
  credits?: number;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'calendar', label: 'Calendar', icon: Calendar },
  { id: 'attendance', label: 'Attendance', icon: BookOpen },
  { id: 'absence', label: 'Absence Planner', icon: CalendarOff },
  { id: 'productivity', label: 'Productivity', icon: Rocket },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

// Stable links for navigation tools, bookmarks and browser history.
function workspaceTab(hash: string): NavTab | undefined {
  if (hash === '#workspace') return 'dashboard';
  return NAV_ITEMS.find(item => hash === '#/' + item.id)?.id;
}

function getCalendarSyncBounds(todayDate: string): { timeMin: string; timeMax: string } {
  const [y, m] = todayDate.split('-').map(Number);
  const startMonth = `${y}-${String(m).padStart(2, '0')}-01`;
  const endNextMonthDate = new Date(Date.UTC(y, m + 1, 0));
  const endNextMonth = `${endNextMonthDate.getUTCFullYear()}-${String(
    endNextMonthDate.getUTCMonth() + 1
  ).padStart(2, '0')}-${String(endNextMonthDate.getUTCDate()).padStart(2, '0')}`;
  return { timeMin: startMonth, timeMax: endNextMonth };
}

function classifyImportedCategory(title: string): 'coding' | 'project' | 'hackathon' | 'learning' | 'goal' {
  const lower = title.toLowerCase();
  if (/hackathon|hack\b/.test(lower)) return 'hackathon';
  if (/project|sprint|build/.test(lower)) return 'project';
  if (/workshop|seminar|meetup|talk|conference|bootcamp|study/.test(lower)) return 'learning';
  if (/coding|code|dsa|leetcode/.test(lower)) return 'coding';
  return 'goal';
}

function AttendWiseShell() {
  const {
    user,
    isDemoUser,
    requiresEmailVerification,
    loading: authLoading,
    authError,
    authNotice,
    googleAccessToken,
    calendarConnected,
    calendarError,
    signInWithGoogle,
    signUpWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    resetPasswordForEmail,
    resendVerificationEmail,
    refreshUserSession,
    clearAuthMessages,
    connectGoogleCalendar,
    clearGoogleCalendarToken,
    clearCalendarError,
    signInAsDemoUser,
    logout,
    getToken,
  } = useAuth();

  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [activeTab, selectTab] = useState<NavTab>(() => workspaceTab(window.location.hash) ?? 'dashboard');
  const setActiveTab = useCallback((tab: NavTab) => {
    if (!NAV_ITEMS.some(item => item.id === tab)) return;
    if (window.location.hash !== '#/' + tab) {
      window.history.pushState({ ...window.history.state, awWorkspace: true }, '', '#/' + tab);
    }
    selectTab(tab);
  }, []);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [forceOnboarding, setForceOnboarding] = useState(false);
  const [showLanding, setShowLanding] = useState(false);

  // Auth Modal State (Sign In / Sign Up)
  const [authModalMode, setAuthModalMode] = useState<'signin' | 'signup' | null>(null);
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [showAuthPassword, setShowAuthPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [verifyingBusy, setVerifyingBusy] = useState(false);

  // Two-way Google Calendar + Gmail schedule sync state
  const [googleCalendarEvents, setGoogleCalendarEvents] = useState<GoogleCalendarEventItem[]>([]);
  const [syncingCalendar, setSyncingCalendar] = useState(false);
  const [lastCalendarSyncAt, setLastCalendarSyncAt] = useState<string | null>(null);
  const [calendarSyncMessage, setCalendarSyncMessage] = useState<string | null>(null);
  const [pendingCalendarRequest, setPendingCalendarRequest] =
    useState<GoogleCalendarSyncRequest | null>(null);
  const [confirmingCalendarWrite, setConfirmingCalendarWrite] = useState(false);
  const [emailScanBusy, setEmailScanBusy] = useState(false);
  const [lastEmailScanAt, setLastEmailScanAt] = useState<string | null>(null);
  const [emailAnalysis, setEmailAnalysis] = useState<EmailSyncAnalysisPayload | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [lastAppliedEmailUndo, setLastAppliedEmailUndo] = useState<{
    appliedCount: number;
    entries: Array<
      | { type: 'delete_added'; id: number }
      | {
          type: 'restore_rescheduled';
          id: number;
          previous: {
            date: string;
            startTime: string;
            endTime: string;
            priority: 'low' | 'medium' | 'high';
            notes: string;
          };
        }
      | { type: 'recreate_deleted'; payload: Omit<ProductivityEvent, 'id' | 'userId'> }
    >;
    restoredFixes: ProposedScheduleFixItem[];
  } | null>(null);
  const [undoingEmailFixes, setUndoingEmailFixes] = useState(false);
  const workspaceRef = useRef<WorkspacePayload | null>(null);
  workspaceRef.current = workspace;
  const autoSyncedTokenRef = useRef<string | null>(null);
  const lastFocusSyncMsRef = useRef<number>(0);

  // Live class-time location tracking & prompt state
  const [locationPrompt, setLocationPrompt] = useState<LocationPromptState | null>(null);
  const [locationBannerMsg, setLocationBannerMsg] = useState<string | null>(null);
  const [locationTrackingStatus, setLocationTrackingStatus] = useState<string | null>(null);
  const [locationPromptBusy, setLocationPromptBusy] = useState(false);
  const notifiedSessionKeysRef = useRef<Set<string>>(new Set());
  const dismissedPromptKeysRef = useRef<Set<string>>(new Set());
  const lastWatchCheckMsRef = useRef<number>(0);

  const todayDate = getLocalTodayISO();
  const useFirestore = Boolean(user && !isDemoUser);

  const fetchWorkspace = useCallback(async (): Promise<WorkspacePayload | null> => {
    if (!user || requiresEmailVerification) return null;
    setLoadingWorkspace(true);
    setWorkspaceError(null);
    try {
      let data: WorkspacePayload;
      if (!isDemoUser) {
        data = await bootstrapFirestoreWorkspace(
          user.uid,
          user.email || '',
          user.displayName || 'Student'
        );
      } else {
        data = await apiRequest<WorkspacePayload>('/api/bootstrap', getToken);
      }
      const hydrated: WorkspacePayload = {
        ...data,
        profile: {
          ...data.profile,
          notificationPrefs: data.profile.notificationPrefs || DEFAULT_NOTIFICATION_PREFS,
          locationSettings: data.profile.locationSettings || DEFAULT_LOCATION_SETTINGS,
        },
      };
      workspaceRef.current = hydrated;
      setWorkspace(hydrated);
      return hydrated;
    } catch (err: unknown) {
      let msg = err instanceof Error ? err.message : 'Failed to load workspace.';
      try {
        const parsed = JSON.parse(msg) as { error?: string };
        if (parsed?.error) msg = parsed.error;
      } catch {
        // ignore plain strings
      }
      setWorkspaceError(msg);
      return null;
    } finally {
      setLoadingWorkspace(false);
    }
  }, [user, isDemoUser, requiresEmailVerification, getToken]);

  useEffect(() => {
    if (user && !requiresEmailVerification) {
      fetchWorkspace();
    } else if (!user) {
      workspaceRef.current = null;
      autoSyncedTokenRef.current = null;
      setWorkspace(null);
      setShowLanding(false);
      setGoogleCalendarEvents([]);
      setLastCalendarSyncAt(null);
      setCalendarSyncMessage(null);
      setEmailAnalysis(null);
      setLastEmailScanAt(null);
      setEmailError(null);
      setLastAppliedEmailUndo(null);
      setLocationPrompt(null);
      setLocationTrackingStatus(null);
      setAuthPassword('');
      setShowAuthPassword(false);
      notifiedSessionKeysRef.current.clear();
      dismissedPromptKeysRef.current.clear();
    }
  }, [user, requiresEmailVerification, fetchWorkspace]);

  const openAuthModal = useCallback(
    (mode: 'signin' | 'signup') => {
      clearAuthMessages();
      setAuthPassword('');
      setShowAuthPassword(false);
      setAuthModalMode(mode);
    },
    [clearAuthMessages]
  );

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthSubmitting(true);
    try {
      if (authModalMode === 'signup') {
        const ok = await signUpWithEmail(authName, authEmail, authPassword);
        if (ok) {
          setAuthPassword('');
          setShowAuthPassword(false);
          setAuthModalMode(null);
          setShowLanding(false);
        }
      } else {
        const ok = await signInWithEmail(authEmail, authPassword);
        if (ok) {
          setAuthPassword('');
          setShowAuthPassword(false);
          setAuthModalMode(null);
          setShowLanding(false);
        }
      }
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleForgotPassword = async () => {
    setAuthSubmitting(true);
    try {
      await resetPasswordForEmail(authEmail);
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleGoogleModalAction = async () => {
    setAuthSubmitting(true);
    try {
      const ok =
        authModalMode === 'signup' ? await signUpWithGoogle() : await signInWithGoogle();
      if (ok) {
        setAuthModalMode(null);
        setShowLanding(false);
        if (!window.history.state?.awWorkspace) {
          window.history.pushState({ awWorkspace: true }, '', workspaceTab(window.location.hash) ? window.location.hash : '#workspace');
        }
      }
    } finally {
      setAuthSubmitting(false);
    }
  };

  const saveProductivityUpdate = useCallback(
    async (id: number, patch: Partial<ProductivityEvent>) => {
      if (useFirestore && user) {
        await updateFirestoreProductivityEvent(user.uid, id, patch);
      } else {
        await apiRequest(`/api/productivity/${id}`, getToken, {
          method: 'PUT',
          body: JSON.stringify(patch),
        });
      }
    },
    [useFirestore, user, getToken]
  );

  const createProductivityItem = useCallback(
    async (payload: Omit<ProductivityEvent, 'id' | 'userId'>): Promise<ProductivityEvent> => {
      if (useFirestore && user) {
        return createFirestoreProductivityEvent(user.uid, payload);
      }
      return apiRequest<ProductivityEvent>('/api/productivity', getToken, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    [useFirestore, user, getToken]
  );

  const syncWithGoogleCalendar = useCallback(
    async (tokenOverride?: string) => {
      const token = tokenOverride || googleAccessToken;
      if (!token) return;
      clearCalendarError();
      setSyncingCalendar(true);
      setCalendarSyncMessage(null);
      try {
        const { timeMin, timeMax } = getCalendarSyncBounds(todayDate);
        const gcalItems = await listGoogleCalendarEvents(token, timeMin, timeMax);
        setGoogleCalendarEvents(gcalItems);

        const existingProds = workspaceRef.current?.productivityEvents || [];
        const byId = new Map(existingProds.map((p) => [p.id, p]));
        let updatedCount = 0;
        let importedCount = 0;

        for (const g of gcalItems) {
          const matched =
            (g.attendwiseProdId ? byId.get(g.attendwiseProdId) : undefined) ||
            existingProds.find((p) => p.notes.includes(`[GCal:${g.id}]`));

          if (matched) {
            const targetStart = g.isAllDay ? matched.startTime : g.startTime;
            const targetEnd = g.isAllDay ? matched.endTime : g.endTime;
            const changed =
              g.summary !== matched.title ||
              g.date !== matched.date ||
              targetStart !== matched.startTime ||
              targetEnd !== matched.endTime ||
              g.completedInCalendar !== matched.completed;

            if (changed) {
              await saveProductivityUpdate(matched.id, {
                title: g.summary,
                date: g.date,
                startTime: targetStart,
                endTime: targetEnd,
                completed: g.completedInCalendar,
              });
              updatedCount++;
            }
          } else if (g.summary && g.summary !== 'Untitled Event') {
            const alreadyByKey = existingProds.some(
              (p) => p.date === g.date && p.title.toLowerCase().trim() === g.summary.toLowerCase().trim()
            );
            if (!alreadyByKey) {
              const cleanedDesc = g.description.slice(0, 260);
              const tag = `[GCal:${g.id}]`;
              await createProductivityItem({
                title: g.summary.slice(0, 140),
                category: classifyImportedCategory(g.summary),
                date: g.date,
                startTime: g.startTime || '18:00',
                endTime: g.endTime > g.startTime ? g.endTime : '19:30',
                completed: g.completedInCalendar,
                priority: 'medium',
                notes: [cleanedDesc, tag].filter(Boolean).join(' ').slice(0, 390),
              });
              importedCount++;
            }
          }
        }

        if (updatedCount > 0 || importedCount > 0) {
          await fetchWorkspace();
        }
        const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        lastFocusSyncMsRef.current = Date.now();
        setLastCalendarSyncAt(nowStr);
        setCalendarSyncMessage(
          `Synced ${gcalItems.length} Google Calendar event${gcalItems.length === 1 ? '' : 's'}` +
            (importedCount > 0 ? ` · imported ${importedCount} new` : '') +
            (updatedCount > 0 ? ` · updated ${updatedCount} edited` : '')
        );
      } catch (err: unknown) {
        if (err instanceof GoogleCalendarAuthError) {
          clearGoogleCalendarToken();
        }
        setCalendarSyncMessage(
          err instanceof Error ? err.message : 'Unable to sync with Google Calendar.'
        );
      } finally {
        setSyncingCalendar(false);
      }
    },
    [
      googleAccessToken,
      todayDate,
      saveProductivityUpdate,
      createProductivityItem,
      fetchWorkspace,
      clearGoogleCalendarToken,
      clearCalendarError,
    ]
  );

  // Automatic two-way pull from Google Calendar on initial connect and tab focus return
  useEffect(() => {
    if (
      !googleAccessToken ||
      !workspace?.profile.onboardingCompleted ||
      requiresEmailVerification ||
      showLanding
    ) {
      return;
    }
    if (autoSyncedTokenRef.current !== googleAccessToken) {
      autoSyncedTokenRef.current = googleAccessToken;
      void syncWithGoogleCalendar(googleAccessToken);
    }

    const onFocusRefresh = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastFocusSyncMsRef.current < 45000) return;
      lastFocusSyncMsRef.current = now;
      void syncWithGoogleCalendar(googleAccessToken);
    };
    window.addEventListener('focus', onFocusRefresh);
    document.addEventListener('visibilitychange', onFocusRefresh);
    return () => {
      window.removeEventListener('focus', onFocusRefresh);
      document.removeEventListener('visibilitychange', onFocusRefresh);
    };
  }, [
    googleAccessToken,
    workspace?.profile.onboardingCompleted,
    requiresEmailVerification,
    showLanding,
    syncWithGoogleCalendar,
  ]);

  const handleConnectGoogleCalendar = useCallback(async () => {
    const token = await connectGoogleCalendar();
    if (token) {
      autoSyncedTokenRef.current = token;
      await syncWithGoogleCalendar(token);
    }
  }, [connectGoogleCalendar, syncWithGoogleCalendar]);

  const handleConfirmGoogleCalendarWrite = useCallback(async () => {
    if (!pendingCalendarRequest) return;
    setConfirmingCalendarWrite(true);
    try {
      let token = googleAccessToken;
      if (!token) {
        token = await connectGoogleCalendar();
      }
      if (!token) {
        return;
      }

      const leadMins = workspaceRef.current?.profile.notificationPrefs?.reminderMinutesBefore ?? 15;
      if (pendingCalendarRequest.mode === 'update' && pendingCalendarRequest.gcalEventId) {
        await updateGoogleCalendarEvent(token, pendingCalendarRequest.gcalEventId, {
          title: pendingCalendarRequest.title,
          date: pendingCalendarRequest.date,
          startTime: pendingCalendarRequest.startTime,
          endTime: pendingCalendarRequest.endTime,
          description: pendingCalendarRequest.description,
          completed: pendingCalendarRequest.completed,
          reminderMinutes: leadMins,
        });
      } else {
        const createdGcal = await createGoogleCalendarEvent(token, {
          title: pendingCalendarRequest.title,
          date: pendingCalendarRequest.date,
          startTime: pendingCalendarRequest.startTime,
          endTime: pendingCalendarRequest.endTime,
          description: pendingCalendarRequest.description,
          attendwiseProdId: pendingCalendarRequest.attendwiseProdId,
          completed: pendingCalendarRequest.completed,
          reminderMinutes: leadMins,
        });
        if (pendingCalendarRequest.attendwiseProdId) {
          const existing = (workspaceRef.current?.productivityEvents || []).find(
            (p) => p.id === pendingCalendarRequest.attendwiseProdId
          );
          if (existing && !existing.notes.includes(`[GCal:${createdGcal.id}]`)) {
            await saveProductivityUpdate(existing.id, {
              notes: `${existing.notes} [GCal:${createdGcal.id}]`.trim().slice(0, 390),
            });
            await fetchWorkspace();
          }
        }
      }

      setPendingCalendarRequest(null);
      await syncWithGoogleCalendar(token);
      setCalendarSyncMessage(
        `Saved "${pendingCalendarRequest.title}" (${pendingCalendarRequest.date}) to Google Calendar.`
      );
    } catch (err: unknown) {
      if (err instanceof GoogleCalendarAuthError) {
        clearGoogleCalendarToken();
      }
      setCalendarSyncMessage(
        err instanceof Error ? err.message : 'Failed to update Google Calendar.'
      );
    } finally {
      setConfirmingCalendarWrite(false);
    }
  }, [
    pendingCalendarRequest,
    googleAccessToken,
    connectGoogleCalendar,
    fetchWorkspace,
    saveProductivityUpdate,
    syncWithGoogleCalendar,
    clearGoogleCalendarToken,
  ]);

  const handleScanEmails = useCallback(async () => {
    setEmailError(null);
    setEmailScanBusy(true);
    try {
      let token = googleAccessToken;
      if (!token) {
        token = await connectGoogleCalendar();
      }
      if (!token) {
        return;
      }

      const emails = await fetchRecentScheduleEmails(token, 24);
      const snap = workspaceRef.current;
      const analysis = await apiRequest<EmailSyncAnalysisPayload>(
        '/api/productivity/sync-emails',
        getToken,
        {
          method: 'POST',
          body: JSON.stringify({
            emails,
            referenceDate: todayDate,
            ...(useFirestore && snap
              ? {
                  workspaceSnapshot: {
                    profile: snap.profile,
                    subjects: snap.subjects,
                    timetableSlots: snap.timetableSlots,
                    academicEvents: snap.academicEvents,
                    attendanceRecords: snap.attendanceRecords,
                    plannedAbsences: snap.plannedAbsences,
                    productivityEvents: snap.productivityEvents,
                  },
                }
              : {}),
          }),
        }
      );

      setEmailAnalysis(analysis);
      setLastEmailScanAt(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      );
    } catch (err: unknown) {
      if (err instanceof GmailAuthError) {
        clearGoogleCalendarToken();
      }
      setEmailError(
        err instanceof Error
          ? err.message
          : 'Unable to scan Gmail messages right now.'
      );
    } finally {
      setEmailScanBusy(false);
    }
  }, [
    googleAccessToken,
    connectGoogleCalendar,
    getToken,
    todayDate,
    useFirestore,
    clearGoogleCalendarToken,
  ]);

  const handleAnalyzeManualEmails = useCallback(
    async (rawText: string, sourceLabel?: string) => {
      setEmailError(null);
      const parsedItems = parsePastedEmailsToItems(rawText, sourceLabel);
      if (parsedItems.length === 0) {
        setEmailError('Paste an email message or upload an .eml/.txt file first.');
        return;
      }
      setEmailScanBusy(true);
      try {
        const snap = workspaceRef.current;
        const analysis = await apiRequest<EmailSyncAnalysisPayload>(
          '/api/productivity/sync-emails',
          getToken,
          {
            method: 'POST',
            body: JSON.stringify({
              emails: parsedItems,
              referenceDate: todayDate,
              ...(useFirestore && snap
                ? {
                    workspaceSnapshot: {
                      profile: snap.profile,
                      subjects: snap.subjects,
                      timetableSlots: snap.timetableSlots,
                      academicEvents: snap.academicEvents,
                      attendanceRecords: snap.attendanceRecords,
                      plannedAbsences: snap.plannedAbsences,
                      productivityEvents: snap.productivityEvents,
                    },
                  }
                : {}),
            }),
          }
        );
        setEmailAnalysis(analysis);
        setLastEmailScanAt(
          new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        );
      } catch (err: unknown) {
        setEmailError(
          err instanceof Error
            ? err.message
            : 'Unable to analyze pasted email content right now.'
        );
      } finally {
        setEmailScanBusy(false);
      }
    },
    [getToken, todayDate, useFirestore]
  );

  const handleApplyEmailFixes = useCallback(
    async (selectedFixes: ProposedScheduleFixItem[], syncToCalendar: boolean) => {
      if (selectedFixes.length === 0) return;
      let firstAddedForCalendar: GoogleCalendarSyncRequest | null = null;
      const existingList = workspaceRef.current?.productivityEvents || [];
      const undoEntries: Array<
        | { type: 'delete_added'; id: number }
        | {
            type: 'restore_rescheduled';
            id: number;
            previous: {
              date: string;
              startTime: string;
              endTime: string;
              priority: 'low' | 'medium' | 'high';
              notes: string;
            };
          }
        | { type: 'recreate_deleted'; payload: Omit<ProductivityEvent, 'id' | 'userId'> }
      > = [];

      for (const fx of selectedFixes) {
        if (fx.type === 'cancel_existing' && fx.targetProductivityId) {
          const prevItem = existingList.find((p) => p.id === fx.targetProductivityId);
          if (prevItem) {
            undoEntries.push({
              type: 'recreate_deleted',
              payload: {
                title: prevItem.title,
                category: prevItem.category,
                date: prevItem.date,
                startTime: prevItem.startTime,
                endTime: prevItem.endTime,
                completed: prevItem.completed,
                priority: prevItem.priority,
                notes: prevItem.notes,
              },
            });
          }
          if (useFirestore && user) {
            await deleteFirestoreProductivityEvent(user.uid, fx.targetProductivityId);
          } else {
            await apiRequest(`/api/productivity/${fx.targetProductivityId}`, getToken, {
              method: 'DELETE',
            });
          }
        } else if (fx.type === 'reschedule' && fx.targetProductivityId) {
          const prevItem = existingList.find((p) => p.id === fx.targetProductivityId);
          if (prevItem) {
            undoEntries.push({
              type: 'restore_rescheduled',
              id: prevItem.id,
              previous: {
                date: prevItem.date,
                startTime: prevItem.startTime,
                endTime: prevItem.endTime,
                priority: (prevItem.priority === 'low' || prevItem.priority === 'high'
                  ? prevItem.priority
                  : 'medium') as 'low' | 'medium' | 'high',
                notes: prevItem.notes,
              },
            });
          }
          await saveProductivityUpdate(fx.targetProductivityId, {
            date: fx.date,
            startTime: fx.startTime,
            endTime: fx.endTime,
            priority: fx.priority,
            notes: fx.notes,
          });
        } else if (fx.type === 'add') {
          const created = await createProductivityItem({
            title: fx.title,
            category: fx.category,
            date: fx.date,
            startTime: fx.startTime,
            endTime: fx.endTime,
            completed: false,
            priority: fx.priority,
            notes: fx.notes,
          });
          undoEntries.push({ type: 'delete_added', id: created.id });
          if (syncToCalendar && !firstAddedForCalendar) {
            firstAddedForCalendar = {
              mode: 'create',
              title: created.title,
              date: created.date,
              startTime: created.startTime,
              endTime: created.endTime,
              description: created.notes,
              attendwiseProdId: created.id,
            };
          }
        }
      }

      if (undoEntries.length > 0) {
        setLastAppliedEmailUndo({
          appliedCount: selectedFixes.length,
          entries: undoEntries,
          restoredFixes: selectedFixes,
        });
      }

      await fetchWorkspace();
      const appliedSet = new Set(selectedFixes.map((f) => f.id));
      setEmailAnalysis((prev) =>
        prev
          ? {
              ...prev,
              proposedFixes: prev.proposedFixes.filter((f) => !appliedSet.has(f.id)),
            }
          : prev
      );

      if (firstAddedForCalendar) {
        setPendingCalendarRequest(firstAddedForCalendar);
      }
    },
    [
      useFirestore,
      user,
      getToken,
      saveProductivityUpdate,
      createProductivityItem,
      fetchWorkspace,
    ]
  );

  const handleUndoLastEmailFixes = useCallback(async () => {
    if (!lastAppliedEmailUndo) return;
    setUndoingEmailFixes(true);
    setEmailError(null);
    try {
      for (const entry of lastAppliedEmailUndo.entries) {
        if (entry.type === 'delete_added') {
          if (useFirestore && user) {
            await deleteFirestoreProductivityEvent(user.uid, entry.id);
          } else {
            await apiRequest(`/api/productivity/${entry.id}`, getToken, {
              method: 'DELETE',
            });
          }
        } else if (entry.type === 'restore_rescheduled') {
          await saveProductivityUpdate(entry.id, entry.previous);
        } else if (entry.type === 'recreate_deleted') {
          await createProductivityItem(entry.payload);
        }
      }

      await fetchWorkspace();
      const restored = lastAppliedEmailUndo.restoredFixes;
      setEmailAnalysis((prev) => {
        if (!prev) return prev;
        const existingIds = new Set(prev.proposedFixes.map((f) => f.id));
        const toAddBack = restored.filter((f) => !existingIds.has(f.id));
        return {
          ...prev,
          proposedFixes: [...toAddBack, ...prev.proposedFixes],
        };
      });
      setLastAppliedEmailUndo(null);
    } catch (err: unknown) {
      setEmailError(
        err instanceof Error ? err.message : 'Unable to undo the last applied fixes.'
      );
    } finally {
      setUndoingEmailFixes(false);
    }
  }, [
    lastAppliedEmailUndo,
    useFirestore,
    user,
    getToken,
    saveProductivityUpdate,
    createProductivityItem,
    fetchWorkspace,
  ]);

  const handleDismissEmailFix = useCallback((fixId: string) => {
    setEmailAnalysis((prev) =>
      prev
        ? {
            ...prev,
            proposedFixes: prev.proposedFixes.filter((f) => f.id !== fixId),
          }
        : prev
    );
  }, []);

  const handleEnterDemo = useCallback(async () => {
    setShowLanding(false);
    setAuthModalMode(null);
    await signInAsDemoUser();
    if (!window.history.state?.awWorkspace) {
      window.history.pushState({ awWorkspace: true }, '', workspaceTab(window.location.hash) ? window.location.hash : '#workspace');
    }
  }, [signInAsDemoUser]);

  const handleReturnToLanding = useCallback(async () => {
    setMobileNavOpen(false);
    setNotifDrawerOpen(false);
    setForceOnboarding(false);
    if (window.history.state?.awWorkspace) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    if (isDemoUser) {
      await logout();
      setShowLanding(false);
    } else {
      setShowLanding(true);
    }
  }, [isDemoUser, logout]);

  useEffect(() => {
    const syncTab = () => {
      const target = workspaceTab(window.location.hash);
      if (!target) return false;
      selectTab(target);
      setMobileNavOpen(false);
      setNotifDrawerOpen(false);
      return true;
    };
    const onPopState = (event: PopStateEvent) => {
      if (syncTab() || !user || event.state?.awWorkspace) return;
      setMobileNavOpen(false);
      setNotifDrawerOpen(false);
      setForceOnboarding(false);
      if (isDemoUser) {
        void logout();
        setShowLanding(false);
      } else {
        setShowLanding(true);
      }
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('hashchange', syncTab);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hashchange', syncTab);
    };
  }, [user, isDemoUser, logout]);

  const engineInput: EngineInput | null = useMemo(() => {
    if (!workspace) return null;
    return {
      subjects: workspace.subjects,
      timetableSlots: workspace.timetableSlots,
      academicEvents: workspace.academicEvents,
      attendanceRecords: workspace.attendanceRecords,
      plannedAbsences: workspace.plannedAbsences,
      workingDays: workspace.profile.workingDays || [1, 2, 3, 4, 5],
      defaultMinAttendance: workspace.profile.defaultMinAttendance || 75,
      semesterStartDate: workspace.profile.semesterStartDate || '',
      semesterEndDate: workspace.profile.semesterEndDate || '',
      referenceDate: todayDate,
    };
  }, [workspace, todayDate]);

  const forecasts = useMemo(
    () => (engineInput ? computeSubjectForecasts(engineInput) : []),
    [engineInput]
  );

  const overallSummary = useMemo(
    () =>
      computeOverallSummary(
        forecasts,
        workspace?.profile.defaultMinAttendance || 75
      ),
    [forecasts, workspace]
  );

  const todaySessions = useMemo(
    () => (engineInput ? getEffectiveSessionsForDate(todayDate, engineInput) : []),
    [engineInput, todayDate]
  );

  const notifications = useMemo(() => {
    if (!engineInput || !workspace) return [];
    return generateNotifications(
      engineInput,
      forecasts,
      workspace.profile.notificationPrefs || DEFAULT_NOTIFICATION_PREFS
    );
  }, [engineInput, forecasts, workspace]);

  const sendClassBrowserNotification = useCallback(
    (
      activeClass: CalendarSessionInstance,
      outcome: 'on_campus' | 'away_from_campus' | 'gps_unavailable',
      distMeters: number | null,
      campusLabel: string,
      forceNotify: boolean
    ) => {
      if (!forceNotify && notifiedSessionKeysRef.current.has(activeClass.key)) {
        return;
      }
      notifiedSessionKeysRef.current.add(activeClass.key);

      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
        return;
      }

      const title =
        outcome === 'on_campus'
          ? `AttendWise: In ${campusLabel} for ${activeClass.subjectName}`
          : outcome === 'away_from_campus'
          ? `AttendWise: ${activeClass.subjectName} class is active`
          : `AttendWise: ${activeClass.subjectName} (${activeClass.startTime})`;

      const body =
        outcome === 'on_campus'
          ? `You are inside campus (${distMeters ?? 0}m from center). Open AttendWise to mark Present or Absent.`
          : outcome === 'away_from_campus'
          ? `Class started and you're ${distMeters ?? '?'}m away from ${campusLabel}. Mark Present or Absent?`
          : `Your ${activeClass.subjectName} class is live (${activeClass.startTime}–${activeClass.endTime}). Mark Present or Absent.`;

      try {
        const notif = new Notification(title, {
          body,
          tag: `attendwise-class-${activeClass.key}`,
        });
        notif.onclick = () => {
          window.focus();
          setActiveTab('dashboard');
          notif.close();
        };
      } catch {
        // Embedded environments may block Notification constructor
      }
    },
    []
  );

  const evaluateCampusProximity = useCallback(
    async ({
      manual = false,
      coordsOverride,
    }: {
      manual?: boolean;
      coordsOverride?: CoordinatesResult;
    } = {}) => {
      if (!workspace) return;
      const loc = workspace.profile.locationSettings;
      const leadMins = workspace.profile.notificationPrefs?.reminderMinutesBefore ?? 15;
      const campusLabel = loc.collegeName || workspace.profile.collegeName || 'campus';

      if (manual) {
        setLocationBannerMsg(null);
      }

      if (!loc.enabled || loc.lat === null || loc.lng === null) {
        setLocationPrompt(null);
        setLocationTrackingStatus(null);
        if (manual) {
          setLocationBannerMsg(
            'Set your campus coordinates in Settings first to use live class-time tracking.'
          );
        }
        return;
      }

      const activeClass = findActiveClassWindow(todaySessions, new Date(), leadMins, 15);
      if (manual && activeClass) {
        dismissedPromptKeysRef.current.delete(activeClass.key);
      }

      if (!activeClass && (loc.askOnlyDuringClass || !manual)) {
        setLocationPrompt(null);
        setLocationTrackingStatus('Live class tracking on · Waiting for next active class window');
        if (manual) {
          setLocationBannerMsg(
            `No scheduled class is active right now (checks automatically ${leadMins}m before through 15m after class).`
          );
        }
        return;
      }

      if (activeClass && !manual && dismissedPromptKeysRef.current.has(activeClass.key)) {
        return;
      }

      try {
        const coords = coordsOverride || (await requestBrowserCoordinates());
        const dist = Math.round(computeDistanceMeters(coords.lat, coords.lng, loc.lat, loc.lng));
        const effectiveRadius = loc.radiusMeters + Math.min(100, coords.accuracy);
        const inside = dist <= effectiveRadius;

        if (activeClass) {
          const status = inside ? 'on_campus' : 'away_from_campus';
          const detail = inside
            ? `Are you attending? Confirm Present or Absent.`
            : `Outside ${loc.radiusMeters}m campus radius. Mark Present if inside, or Absent if away.`;

          setLocationPrompt({
            session: activeClass,
            status,
            distanceMeters: dist,
            radiusMeters: loc.radiusMeters,
            campusName: campusLabel,
            detail,
          });
          setLocationTrackingStatus(
            inside
              ? `Live class check · Inside ${campusLabel} (${dist}m away)`
              : `Live class check · ${dist}m away from ${campusLabel}`
          );
          sendClassBrowserNotification(activeClass, status, dist, campusLabel, manual);
        } else {
          setLocationPrompt(null);
          setLocationTrackingStatus(
            inside
              ? `Inside ${campusLabel} (${dist}m from center)`
              : `${dist}m away from ${campusLabel}`
          );
          if (manual) {
            setLocationBannerMsg(
              inside
                ? `You are inside ${campusLabel} (${dist}m from center).`
                : `You are ${dist}m away from ${campusLabel} (geofence ${loc.radiusMeters}m).`
            );
          }
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : 'Unable to check campus location.';
        if (activeClass) {
          setLocationPrompt({
            session: activeClass,
            status: 'gps_unavailable',
            distanceMeters: null,
            radiusMeters: loc.radiusMeters,
            campusName: campusLabel,
            detail: `${errMsg} You can still mark Present or Absent below.`,
          });
          setLocationTrackingStatus(`Live class check · GPS unavailable (${activeClass.subjectName})`);
          sendClassBrowserNotification(activeClass, 'gps_unavailable', null, campusLabel, manual);
        } else if (manual) {
          setLocationBannerMsg(errMsg);
        }
      }
    },
    [workspace, todaySessions, sendClassBrowserNotification]
  );

  const handleCheckCampusProximity = useCallback(async () => {
    await evaluateCampusProximity({ manual: true });
  }, [evaluateCampusProximity]);

  const activeLiveClass = useMemo(() => {
    if (!workspace) return null;
    const leadMins = workspace.profile.notificationPrefs?.reminderMinutesBefore ?? 15;
    return findActiveClassWindow(todaySessions, new Date(), leadMins, 15);
  }, [workspace, todaySessions]);

  const activeLiveClassKey = activeLiveClass?.key || null;

  // Automatic class-time location tracking loop (fires notification + Present/Absent prompt when a class begins)
  useEffect(() => {
    if (
      !workspace ||
      !workspace.profile.onboardingCompleted ||
      requiresEmailVerification ||
      showLanding
    ) {
      return;
    }
    const loc = workspace.profile.locationSettings;
    if (!loc.enabled || loc.lat === null || loc.lng === null) {
      setLocationPrompt(null);
      setLocationTrackingStatus(null);
      return;
    }

    void evaluateCampusProximity({ manual: false });
    const intervalId = window.setInterval(() => {
      void evaluateCampusProximity({ manual: false });
    }, 30000);

    let watchId: number | null = null;
    if (activeLiveClassKey && typeof navigator !== 'undefined' && navigator.geolocation) {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          const now = Date.now();
          if (now - lastWatchCheckMsRef.current < 15000) return;
          lastWatchCheckMsRef.current = now;
          void evaluateCampusProximity({
            manual: false,
            coordsOverride: {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracy: pos.coords.accuracy,
            },
          });
        },
        () => {
          // Handled via periodic check fallback
        },
        { enableHighAccuracy: true, maximumAge: 15000, timeout: 10000 }
      );
    }

    return () => {
      window.clearInterval(intervalId);
      if (watchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchId);
      }
    };
  }, [
    workspace,
    requiresEmailVerification,
    showLanding,
    activeLiveClassKey,
    evaluateCampusProximity,
  ]);

  // Action handlers
  const handleMarkAttendance = async (
    sess: CalendarSessionInstance,
    status: 'attended' | 'missed' | 'cancelled',
    method: 'manual' | 'location_assisted' = 'manual'
  ) => {
    if (useFirestore && user && workspace) {
      await upsertFirestoreAttendanceRecord(
        user.uid,
        {
          recordId: sess.recordId,
          subjectId: sess.subjectId,
          slotId: sess.slotId,
          date: sess.date,
          startTime: sess.startTime,
          endTime: sess.endTime,
          status,
          verificationMethod: method,
          notes: sess.notes,
        },
        workspace.attendanceRecords
      );
    } else {
      await apiRequest('/api/attendance', getToken, {
        method: 'POST',
        body: JSON.stringify({
          recordId: sess.recordId,
          subjectId: sess.subjectId,
          slotId: sess.slotId,
          date: sess.date,
          startTime: sess.startTime,
          endTime: sess.endTime,
          status,
          verificationMethod: method,
          notes: sess.notes,
        }),
      });
    }
    if (locationPrompt?.session.key === sess.key) {
      setLocationPrompt(null);
    }
    await fetchWorkspace();
  };

  const handleDismissLocationPrompt = useCallback(() => {
    if (locationPrompt) {
      dismissedPromptKeysRef.current.add(locationPrompt.session.key);
      setLocationPrompt(null);
    }
  }, [locationPrompt]);

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-canvas">
        <Loader2 className="w-6 h-6 animate-spin text-accent" />
      </div>
    );
  }

  // Email verification gate for newly signed-up / unverified Email+Password accounts
  if (user && requiresEmailVerification && !showLanding) {
    return (
      <div className="min-h-screen bg-canvas text-ink flex items-center justify-center p-6">
        <div className="aw-card-3d max-w-md w-full p-6 sm:p-8 space-y-5">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={handleReturnToLanding}
              className="inline-flex items-center gap-2 text-xs font-semibold text-accent hover:underline"
            >
              <Home className="w-4 h-4" />
              Back to Home
            </button>
            <ThemeToggle />
          </div>

          <div className="space-y-2">
            <div className="w-11 h-11 rounded-xl bg-accent-soft border border-accent/30 text-accent flex items-center justify-center">
              <Mail className="w-5 h-5" />
            </div>
            <h1 className="text-xl font-bold font-display text-ink">
              Verify your email to unlock your cloud workspace
            </h1>
            <p className="text-xs text-muted leading-relaxed">
              We require verified email ownership before reading or saving data to your private cloud database for{' '}
              <span className="font-semibold text-ink">{user.email}</span>.
            </p>
          </div>

          {authError && (
            <div className="p-3 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md">
              {authError}
            </div>
          )}
          {authNotice && (
            <div className="p-3 text-xs text-safe bg-safe-soft border border-safe/30 rounded-md">
              {authNotice}
            </div>
          )}

          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              disabled={verifyingBusy}
              onClick={async () => {
                setVerifyingBusy(true);
                try {
                  await refreshUserSession();
                } finally {
                  setVerifyingBusy(false);
                }
              }}
              className="w-full aw-btn-3d py-2.5 px-4 text-xs font-semibold inline-flex items-center justify-center gap-2"
            >
              {verifyingBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              I&apos;ve verified my email — continue
            </button>

            <button
              type="button"
              onClick={resendVerificationEmail}
              className="w-full aw-btn-3d-secondary py-2.5 px-4 text-xs font-semibold"
            >
              Resend verification email
            </button>

            <button
              type="button"
              onClick={logout}
              className="w-full py-2 text-xs font-medium text-muted hover:text-crit"
            >
              Sign out / Use another account
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!user || showLanding) {
    return (
      <div className="min-h-screen bg-canvas text-ink flex flex-col">
        {/* Top Bar: Wordmark — Navigation — Action */}
        <header className="sticky top-0 z-30 bg-surface/80 backdrop-blur-xl border-b border-rule/80">
          <div className="max-w-6xl w-full mx-auto px-6 h-16 flex items-center justify-between gap-6">
            <a
              href="#top"
              className="flex items-center gap-2.5 text-lg font-bold tracking-tight text-ink font-display whitespace-nowrap shrink-0"
            >
              <span className="w-8 h-8 rounded-[10px] flex items-center justify-center aw-btn-3d shrink-0 pointer-events-none">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M5.5 7.5H18.5M5.5 12H12.5M5.5 16.5H9.5M14 15.5L16.25 17.75L19.5 13"
                    stroke="#ffffff"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              AttendWise
            </a>

            <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-muted">
              <a
                href="#imports"
                className="hover:text-accent transition-colors duration-150 whitespace-nowrap shrink-0"
              >
                Imports
              </a>
              <a
                href="#forecasting"
                className="hover:text-accent transition-colors duration-150 whitespace-nowrap shrink-0"
              >
                Forecasting
              </a>
              <a
                href="#planner"
                className="hover:text-accent transition-colors duration-150 whitespace-nowrap shrink-0"
              >
                Focus days
              </a>
            </nav>

            <div className="shrink-0 flex items-center gap-2.5">
              <ThemeToggle />
              <button
                type="button"
                onClick={() => openAuthModal('signin')}
                className="aw-btn-3d-secondary px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={() => openAuthModal('signup')}
                className="aw-btn-3d px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
              >
                Sign up
              </button>
              {user && !requiresEmailVerification && (
                <button
                  type="button"
                  onClick={() => {
                    setShowLanding(false);
                    if (!window.history.state?.awWorkspace) {
                      window.history.pushState({ awWorkspace: true }, '', workspaceTab(window.location.hash) ? window.location.hash : '#workspace');
                    }
                  }}
                  className="hidden sm:inline-flex items-center px-3 py-2 text-xs font-semibold text-accent hover:underline underline-offset-4 whitespace-nowrap shrink-0"
                >
                  Open workspace
                </button>
              )}
            </div>
          </div>
        </header>

        <main id="top" className="flex-1">
          {/* Architectural Drafting-Ledger Hero */}
          <section className="aw-draft-grid border-b border-rule/80">
            <div className="max-w-6xl w-full mx-auto px-6 py-14 lg:py-20">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-14 items-stretch aw-reveal">
                <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
                  <p className="text-xs font-semibold tracking-wide text-warn">
                    Smart semester forecasting · Cloud-synced attendance ledger
                  </p>

                  <h1 className="font-display text-[clamp(2.35rem,4.1vw,3.65rem)] font-bold text-ink tracking-[-0.025em] leading-[1.06] text-balance">
                    Know how many classes you can skip before the semester catches up.
                  </h1>

                  <p className="text-[16px] text-muted leading-[1.6] max-w-[54ch]">
                    Upload your weekly timetable and college calendar. AttendWise strips out holidays, tracks every lecture against your minimum requirement, and syncs your semester permanently in your account.
                  </p>

                  {authError && !authModalMode && (
                    <div className="aw-tile-coral p-3.5 text-xs text-crit font-medium max-w-md">
                      {authError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => openAuthModal('signup')}
                      className="aw-btn-3d px-6 py-3 text-sm font-semibold whitespace-nowrap"
                    >
                      Sign up free
                    </button>
                    <button
                      type="button"
                      onClick={() => openAuthModal('signin')}
                      className="aw-btn-3d-secondary px-5 py-3 text-sm font-semibold whitespace-nowrap"
                    >
                      Sign in
                    </button>
                    <button
                      type="button"
                      onClick={handleEnterDemo}
                      className="px-4 py-3 text-sm font-semibold text-accent hover:underline underline-offset-4 whitespace-nowrap"
                    >
                      Open demo mode
                    </button>
                  </div>

                  {user && (
                    <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-muted border border-rule bg-surface/60 rounded-md px-3.5 py-2.5 max-w-md">
                      <span className="truncate">
                        Active session:{' '}
                        <strong className="text-ink font-medium">
                          {user.email || user.displayName || 'Signed in user'}
                        </strong>
                      </span>
                      <div className="flex items-center gap-2 ml-auto shrink-0">
                        {!requiresEmailVerification && (
                          <button
                            type="button"
                            onClick={() => {
                              setShowLanding(false);
                              if (!window.history.state?.awWorkspace) {
                                window.history.pushState({ awWorkspace: true }, '', workspaceTab(window.location.hash) ? window.location.hash : '#workspace');
                              }
                            }}
                            className="font-semibold text-accent hover:underline"
                          >
                            Continue
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={logout}
                          className="font-semibold text-crit hover:underline"
                        >
                          Sign out
                        </button>
                      </div>
                    </div>
                  )}

                  <p className="text-xs text-muted pt-1 max-w-[52ch]">
                    Works with timetable PDFs, spreadsheet exports, and photos. Sign in with Google or Email to store all classes, records, and focus plans permanently.
                  </p>
                </div>

                {/* Right focal visual: Soft 3D elevated study photo + vibrant course card */}
                <div className="lg:col-span-6 flex flex-col aw-card-3d aw-card-3d-lift overflow-hidden">
                  <div className="relative flex-1 min-h-[240px] lg:min-h-[300px] bg-subtle overflow-hidden">
                    <img
                      src={heroStudyImg}
                      alt="University study table with notebook overlooking campus courtyard"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="p-5 sm:p-6 border-t border-rule bg-surface space-y-4">
                    <div className="flex items-baseline justify-between gap-4">
                      <div>
                        <div className="text-sm font-bold text-ink font-display">
                          Linear Algebra
                        </div>
                        <div className="text-xs text-muted">
                          Minimum required: 75%
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-2xl font-bold font-mono tabular-nums text-accent leading-none">
                          80.00%
                        </div>
                        <div className="text-xs font-semibold text-safe mt-1">
                          2 safe skips left
                        </div>
                      </div>
                    </div>
                    <div className="relative h-3 aw-inset-track rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: '80%',
                          background: 'linear-gradient(90deg, #0e29de 0%, #4c6bff 60%, #fca709 100%)',
                        }}
                      />
                      <div
                        className="absolute inset-y-0 w-0.5 bg-crit"
                        style={{ left: '75%' }}
                        aria-hidden="true"
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs text-muted font-mono tabular-nums">
                      <span>24 attended of 30 classes</span>
                      <span className="text-crit font-semibold">75% threshold</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Vibrant layered 3D feature tiles */}
          <section className="max-w-6xl w-full mx-auto px-6 py-16 lg:py-20">
            <div className="max-w-2xl mb-10 space-y-2.5">
              <h2 className="text-2xl sm:text-3xl font-bold font-display text-ink tracking-[-0.02em] text-balance">
                Built around real college rules, not rough estimates.
              </h2>
              <p className="text-sm sm:text-[15px] text-muted leading-relaxed">
                Substituted weekday timetables, exam windows, cancelled lectures, and custom per-course requirements stay separated so your math stays honest.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div id="imports" className="aw-tile-cobalt p-6 space-y-3">
                <div className="w-10 h-10 rounded-xl bg-[#0e29de] text-[#fefefe] flex items-center justify-center shadow-[0_8px_20px_-6px_rgba(14,41,222,0.7)]">
                  <Calendar className="w-5 h-5" />
                </div>
                <h3 className="text-lg font-bold font-display text-ink">
                  Timetable and calendar import
                </h3>
                <p className="text-sm text-muted leading-relaxed">
                  Drop in photos, PDFs, or spreadsheets of your semester schedule and holiday list. Review every extracted class slot and exam date before saving it to your term.
                </p>
                <p className="text-xs font-semibold text-accent pt-1">
                  Supports PNG, JPG, PDF, XLSX, CSV, or pasted text.
                </p>
              </div>

              <div id="forecasting" className="aw-tile-emerald p-6 space-y-3">
                <div className="w-10 h-10 rounded-xl bg-safe text-white flex items-center justify-center shadow-sm">
                  <BarChart3 className="w-5 h-5" />
                </div>
                <h3 className="text-lg font-bold font-display text-ink">
                  Multi-week absence simulator
                </h3>
                <p className="text-sm text-muted leading-relaxed">
                  Plan next semester week by week, toggle leave windows, or simulate skipping upcoming lectures. Watch immediate and end-of-term percentages update live.
                </p>
                <p className="text-xs font-semibold text-safe pt-1">
                  Shows exact consecutive classes needed to recover.
                </p>
              </div>

              <div id="planner" className="aw-tile-amber p-6 space-y-3">
                <div className="w-10 h-10 rounded-xl bg-[#fca709] text-[#020203] flex items-center justify-center shadow-[0_8px_20px_-6px_rgba(252,167,9,0.55)]">
                  <Rocket className="w-5 h-5" />
                </div>
                <h3 className="text-lg font-bold font-display text-ink">
                  Open days and campus check-in
                </h3>
                <p className="text-sm text-muted leading-relaxed">
                  Scan upcoming weeks for low-load days to block coding sprints or project work. Turn on optional campus proximity checks to get Present or Absent reminders during live class hours.
                </p>
                <p className="text-xs font-semibold text-warn pt-1">
                  Location prompts stay off unless you enable them.
                </p>
              </div>
            </div>
          </section>
        </main>

        <footer className="border-t border-rule">
          <div className="max-w-6xl w-full mx-auto px-6 py-7 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-muted">
            <span className="font-semibold text-ink font-display">AttendWise</span>
            <span>Attendance ledger and semester planner for university students</span>
          </div>
        </footer>

        {/* Dedicated Sign In / Sign Up Modal */}
        {authModalMode && (
          <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="aw-card-3d w-full max-w-md p-6 sm:p-7 space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold font-display text-ink">
                    {authModalMode === 'signup' ? 'Create your AttendWise account' : 'Sign in to AttendWise'}
                  </h2>
                  <p className="text-xs text-muted mt-0.5">
                    {authModalMode === 'signup'
                      ? 'Save your timetable, attendance records, and focus plans securely in the cloud.'
                      : 'Access your saved semester courses and attendance history.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAuthPassword('');
                    setShowAuthPassword(false);
                    setAuthModalMode(null);
                  }}
                  aria-label="Close authentication modal"
                  className="p-1 text-muted hover:text-ink rounded"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Tabs: Sign In vs Sign Up */}
              <div className="grid grid-cols-2 gap-2 p-1 rounded-lg bg-subtle border border-rule">
                <button
                  type="button"
                  onClick={() => openAuthModal('signin')}
                  className={`py-2 text-xs font-semibold rounded-md transition-colors ${
                    authModalMode === 'signin'
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => openAuthModal('signup')}
                  className={`py-2 text-xs font-semibold rounded-md transition-colors ${
                    authModalMode === 'signup'
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  Sign Up
                </button>
              </div>

              <button
                type="button"
                disabled={authSubmitting}
                onClick={handleGoogleModalAction}
                className="w-full aw-btn-3d-secondary py-2.5 px-4 text-xs font-semibold inline-flex items-center justify-center gap-2"
              >
                <ShieldCheck className="w-4 h-4 text-accent" />
                {authModalMode === 'signup' ? 'Sign up with Google' : 'Continue with Google'}
              </button>

              <div className="relative flex items-center py-0.5">
                <div className="flex-grow border-t border-rule" />
                <span className="shrink mx-3 text-[11px] text-muted">or use email &amp; password</span>
                <div className="flex-grow border-t border-rule" />
              </div>

              {authError && (
                <div className="p-3 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md">
                  {authError}
                </div>
              )}
              {authNotice && (
                <div className="p-3 text-xs text-safe bg-safe-soft border border-safe/30 rounded-md">
                  {authNotice}
                </div>
              )}

              <form onSubmit={handleAuthSubmit} className="space-y-3.5">
                {authModalMode === 'signup' && (
                  <div>
                    <label className="block text-xs font-medium text-ink mb-1">
                      Full Name
                    </label>
                    <input
                      type="text"
                      name="name"
                      autoComplete="name"
                      required
                      value={authName}
                      onChange={(e) => setAuthName(e.target.value)}
                      placeholder="e.g. Aarav Sharma"
                      className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-ink mb-1">
                    Email Address
                  </label>
                  <input
                    type="email"
                    name="email"
                    autoComplete="email"
                    required
                    value={authEmail}
                    onChange={(e) => setAuthEmail(e.target.value)}
                    placeholder="student@university.edu"
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-ink">
                      Password
                    </label>
                    {authModalMode === 'signin' && (
                      <button
                        type="button"
                        disabled={authSubmitting}
                        onClick={handleForgotPassword}
                        className="text-[11px] font-medium text-accent hover:underline"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      type={showAuthPassword ? 'text' : 'password'}
                      name="password"
                      autoComplete={authModalMode === 'signup' ? 'new-password' : 'current-password'}
                      required
                      minLength={authModalMode === 'signup' ? 8 : 6}
                      value={authPassword}
                      onChange={(e) => setAuthPassword(e.target.value)}
                      placeholder={
                        authModalMode === 'signup'
                          ? 'Min 8 chars (letters + numbers)'
                          : 'Enter your password'
                      }
                      className="w-full pl-3 pr-9 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAuthPassword((prev) => !prev)}
                      aria-label={showAuthPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                    >
                      {showAuthPassword ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full aw-btn-3d py-2.5 px-4 text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {authSubmitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  {authModalMode === 'signup' ? 'Create Account' : 'Sign In'}
                </button>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (loadingWorkspace && !workspace) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-canvas">
        <div className="text-center space-y-2">
          <Loader2 className="w-6 h-6 animate-spin text-accent mx-auto" />
          <p className="text-xs text-muted">Loading your semester…</p>
        </div>
      </div>
    );
  }

  if (workspaceError && !workspace) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-canvas p-6">
        <div className="bg-surface border border-rule rounded-md p-6 max-w-md w-full space-y-3 text-center">
          <p className="text-sm font-semibold text-ink font-display">Could not load workspace</p>
          <p className="text-xs text-crit">{workspaceError}</p>
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={fetchWorkspace}
              className="px-4 py-2 text-xs font-semibold text-accent-ink bg-accent hover:bg-accent-hover rounded-md transition-colors duration-150"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={handleReturnToLanding}
              className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md"
            >
              Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (workspace && (!workspace.profile.onboardingCompleted || forceOnboarding)) {
    return (
      <OnboardingWizard
        initialProfile={workspace.profile}
        initialSubjects={workspace.subjects}
        initialTimetableSlots={workspace.timetableSlots}
        initialAcademicEvents={workspace.academicEvents}
        onCancel={forceOnboarding ? () => setForceOnboarding(false) : undefined}
        onReturnToLanding={handleReturnToLanding}
        onComplete={async () => {
          setForceOnboarding(false);
          await fetchWorkspace();
        }}
      />
    );
  }

  if (!workspace || !engineInput) return null;

  const upcomingHolidays = workspace.academicEvents.filter(
    (ev) =>
      ev.endDate >= todayDate &&
      ['public_holiday', 'college_holiday', 'semester_holiday', 'vacation', 'exam'].includes(
        ev.eventType
      )
  );
  const upcomingProductivity = workspace.productivityEvents.filter(
    (p) => p.date >= todayDate && !p.completed
  );

  const displayInitial = (workspace.profile.name || user.displayName || user.email || 'S')
    .trim()
    .charAt(0)
    .toUpperCase();

  return (
    <div className="min-h-screen bg-canvas text-ink flex">
      {/* Desktop DirectSync Obsidian Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 aw-sidebar-surface shrink-0 sticky top-0 h-screen">
        <div className="px-5 h-16 border-b border-rule flex items-center">
          <button
            type="button"
            onClick={handleReturnToLanding}
            title="Go to landing page"
            className="flex items-center gap-3 text-left hover:opacity-90 transition-opacity"
          >
            <span className="w-9 h-9 rounded-xl flex items-center justify-center aw-btn-3d shrink-0 pointer-events-none">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M5.5 7.5H18.5M5.5 12H12.5M5.5 16.5H9.5M14 15.5L16.25 17.75L19.5 13"
                  stroke="#fefefe"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="text-base font-bold tracking-tight text-ink font-display whitespace-nowrap">
              AttendWise
            </span>
          </button>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <a
                key={item.id}
                href={'#/' + item.id}
                aria-current={active ? 'page' : undefined}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  setActiveTab(item.id);
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-[13px] transition-all duration-150 whitespace-nowrap ${
                  active
                    ? 'aw-btn-3d font-semibold'
                    : 'text-muted font-medium hover:bg-subtle hover:text-ink'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    active ? 'text-[#fefefe]' : 'text-muted'
                  }`}
                />
                <span>{item.label}</span>
              </a>
            );
          })}
        </nav>

        <div className="p-4 border-t border-rule space-y-3">
          <div className="flex items-center gap-3 min-w-0 px-1">
            <div className="w-9 h-9 rounded-xl bg-accent-soft border border-accent/30 text-accent font-display font-bold text-sm flex items-center justify-center shrink-0">
              {displayInitial}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-ink truncate">
                {workspace.profile.name || user.displayName || 'Student'}
              </div>
              <div className="text-[11px] text-muted truncate">
                {isDemoUser ? 'Demo session' : user.email}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={logout}
            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium text-muted hover:text-crit hover:bg-crit-soft rounded-xl transition-colors duration-150 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/45"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[80%] bg-surface h-full border-r border-rule flex flex-col z-10">
            <div className="px-5 h-14 border-b border-rule flex items-center justify-between">
              <button
                type="button"
                onClick={handleReturnToLanding}
                title="Go to landing page"
                className="text-base font-bold text-ink font-display hover:text-accent transition-colors"
              >
                AttendWise
              </button>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation"
                className="p-1.5 text-muted hover:text-ink rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-0.5">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <a
                    key={item.id}
                    href={'#/' + item.id}
                    aria-current={active ? 'page' : undefined}
                    onClick={(event) => {
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors duration-150 ${
                      active
                        ? 'bg-accent-soft text-accent font-semibold'
                        : 'text-muted hover:bg-subtle hover:text-ink'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </a>
                );
              })}
            </nav>
            <div className="p-4 border-t border-rule space-y-2">
              <ThemeToggle showLabel className="w-full" />
              <button
                type="button"
                onClick={logout}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-crit hover:bg-crit-soft rounded-md"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 lg:h-16 bg-canvas/85 backdrop-blur-xl border-b border-rule px-4 sm:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden aw-btn-3d-secondary p-1.5 text-ink"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-base font-bold text-ink truncate font-display">
              {NAV_ITEMS.find((n) => n.id === activeTab)?.label}
            </div>
          </div>

          <div className="relative flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleReturnToLanding}
              aria-label="Back to landing page"
              title="Back to landing page"
              className="aw-btn-3d-secondary w-9 h-9 inline-flex items-center justify-center text-ink"
            >
              <Home className="w-4 h-4 text-accent" />
            </button>
            <ThemeToggle />
            <button
              type="button"
              onClick={() => setNotifDrawerOpen((o) => !o)}
              aria-label="Notifications"
              className="relative aw-btn-3d-secondary w-9 h-9 inline-flex items-center justify-center text-ink"
            >
              <Bell className="w-4 h-4 text-accent" />
              {notifications.length > 0 && (
                <span className="absolute -top-1.5 -right-1.5 text-[10px] font-mono font-bold text-[#020203] bg-[#fca709] rounded-full px-1.5 py-0.5 leading-none shadow-sm">
                  {notifications.length}
                </span>
              )}
            </button>

            {notifDrawerOpen && (
              <div className="absolute right-0 top-12 w-80 sm:w-96 aw-card-3d z-40 overflow-hidden">
                <div className="px-4 py-3 border-b border-rule flex items-center justify-between">
                  <span className="text-xs font-semibold text-ink">
                    Notifications ({notifications.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setNotifDrawerOpen(false)}
                    aria-label="Close notifications"
                    className="text-muted hover:text-ink"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {notifications.length === 0 ? (
                  <p className="p-4 text-xs text-muted">No active notifications.</p>
                ) : (
                  <div className="max-h-80 overflow-y-auto divide-y divide-rule">
                    {notifications.map((n) => (
                      <div key={n.id} className="p-3.5 space-y-0.5">
                        <div className="text-xs font-semibold text-ink">{n.title}</div>
                        <p className="text-xs text-muted">{n.message}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto space-y-6">
          {locationBannerMsg && (
            <div className="bg-surface border border-rule rounded-md px-4 py-3 flex items-center justify-between text-xs text-ink">
              <span>{locationBannerMsg}</span>
              <button
                type="button"
                onClick={() => setLocationBannerMsg(null)}
                aria-label="Dismiss location notice"
                className="text-muted hover:text-ink"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Persistent Live Class-Time Location Prompt when user is outside Dashboard tab */}
          {locationPrompt && activeTab !== 'dashboard' && (
            <div
              className={`rounded-md p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border ${
                locationPrompt.status === 'on_campus'
                  ? 'bg-safe-soft border-safe/40'
                  : locationPrompt.status === 'away_from_campus'
                  ? 'bg-warn-soft border-warn/40'
                  : 'bg-accent-soft border-accent/30'
              }`}
            >
              <div className="flex items-start gap-3">
                <MapPin
                  className={`w-5 h-5 mt-0.5 shrink-0 ${
                    locationPrompt.status === 'on_campus'
                      ? 'text-safe'
                      : locationPrompt.status === 'away_from_campus'
                      ? 'text-warn'
                      : 'text-accent'
                  }`}
                />
                <div>
                  <div className="text-sm font-semibold text-ink font-display">
                    {locationPrompt.status === 'on_campus'
                      ? `In class range (${locationPrompt.distanceMeters ?? 0}m from ${locationPrompt.campusName})`
                      : locationPrompt.status === 'away_from_campus'
                      ? `Live class active — ${locationPrompt.distanceMeters ?? '?'}m away from ${locationPrompt.campusName}`
                      : 'Live class active now'}
                  </div>
                  <p className="text-xs text-muted mt-0.5">
                    <span className="font-semibold text-ink">
                      {locationPrompt.session.subjectName}
                    </span>{' '}
                    ({locationPrompt.session.startTime}–{locationPrompt.session.endTime}) ·{' '}
                    {locationPrompt.detail}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={locationPromptBusy}
                  onClick={async () => {
                    setLocationPromptBusy(true);
                    try {
                      await handleMarkAttendance(
                        locationPrompt.session,
                        'attended',
                        'location_assisted'
                      );
                    } finally {
                      setLocationPromptBusy(false);
                    }
                  }}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-safe hover:opacity-90 rounded-md whitespace-nowrap"
                >
                  Mark Present
                </button>
                <button
                  type="button"
                  disabled={locationPromptBusy}
                  onClick={async () => {
                    setLocationPromptBusy(true);
                    try {
                      await handleMarkAttendance(
                        locationPrompt.session,
                        'missed',
                        'location_assisted'
                      );
                    } finally {
                      setLocationPromptBusy(false);
                    }
                  }}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-crit hover:opacity-90 rounded-md whitespace-nowrap"
                >
                  Mark Absent
                </button>
                <button
                  type="button"
                  onClick={handleDismissLocationPrompt}
                  aria-label="Dismiss class prompt"
                  className="p-1.5 text-muted hover:text-ink rounded"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {activeTab === 'dashboard' && (
            <DashboardView
              studentName={workspace.profile.name}
              collegeName={workspace.profile.collegeName}
              semester={workspace.profile.semester}
              todayDate={todayDate}
              overallSummary={overallSummary}
              forecasts={forecasts}
              todaySessions={todaySessions}
              upcomingHolidays={upcomingHolidays}
              upcomingProductivity={upcomingProductivity}
              notifications={notifications}
              locationPrompt={locationPrompt}
              locationTrackingStatus={locationTrackingStatus}
              onDismissLocationPrompt={handleDismissLocationPrompt}
              locationEnabled={workspace.profile.locationSettings.enabled}
              onCheckCampusProximity={handleCheckCampusProximity}
              onMarkAttendance={handleMarkAttendance}
              onNavigate={(tab) => setActiveTab(tab as NavTab)}
            />
          )}

          {activeTab === 'calendar' && (
            <CalendarView
              todayDate={todayDate}
              subjects={workspace.subjects}
              timetableSlots={workspace.timetableSlots}
              academicEvents={workspace.academicEvents}
              attendanceRecords={workspace.attendanceRecords}
              plannedAbsences={workspace.plannedAbsences}
              productivityEvents={workspace.productivityEvents}
              googleCalendarEvents={googleCalendarEvents}
              calendarConnected={calendarConnected}
              syncingCalendar={syncingCalendar}
              onConnectGoogleCalendar={handleConnectGoogleCalendar}
              onSyncGoogleCalendar={() => syncWithGoogleCalendar()}
              workingDays={workspace.profile.workingDays}
              semesterStartDate={workspace.profile.semesterStartDate}
              semesterEndDate={workspace.profile.semesterEndDate}
              onMarkAttendance={(sess, status) => handleMarkAttendance(sess, status)}
              onAddExtraClass={async (payload) => {
                if (useFirestore && user) {
                  await upsertFirestoreAttendanceRecord(
                    user.uid,
                    payload,
                    workspace.attendanceRecords
                  );
                } else {
                  await apiRequest('/api/attendance', getToken, {
                    method: 'POST',
                    body: JSON.stringify(payload),
                  });
                }
                await fetchWorkspace();
              }}
              onCreateAcademicEvent={async (payload) => {
                if (useFirestore && user) {
                  await createFirestoreAcademicEvent(user.uid, payload);
                } else {
                  await apiRequest('/api/calendar-events', getToken, {
                    method: 'POST',
                    body: JSON.stringify(payload),
                  });
                }
                await fetchWorkspace();
              }}
              onImportAcademicEvents={async (events) => {
                if (useFirestore && user) {
                  await batchCreateFirestoreAcademicEvents(user.uid, events);
                } else {
                  await apiRequest('/api/calendar-events/batch', getToken, {
                    method: 'POST',
                    body: JSON.stringify({ events }),
                  });
                }
                await fetchWorkspace();
              }}
              onDeleteAcademicEvent={async (id) => {
                if (useFirestore && user) {
                  await deleteFirestoreAcademicEvent(user.uid, id);
                } else {
                  await apiRequest(`/api/calendar-events/${id}`, getToken, { method: 'DELETE' });
                }
                await fetchWorkspace();
              }}
              onCreateProductivity={async (payload) => {
                await createProductivityItem(payload);
                await fetchWorkspace();
              }}
              onDeleteProductivity={async (id) => {
                if (useFirestore && user) {
                  await deleteFirestoreProductivityEvent(user.uid, id);
                } else {
                  await apiRequest(`/api/productivity/${id}`, getToken, { method: 'DELETE' });
                }
                await fetchWorkspace();
              }}
            />
          )}

          {activeTab === 'attendance' && (
            <AttendanceView
              defaultMinAttendance={workspace.profile.defaultMinAttendance}
              forecasts={forecasts}
              timetableSlots={workspace.timetableSlots}
              attendanceRecords={workspace.attendanceRecords}
              todayDate={todayDate}
              onCreateSubject={async (payload) => {
                if (useFirestore && user) {
                  await createFirestoreSubject(user.uid, payload);
                } else {
                  await apiRequest('/api/subjects', getToken, {
                    method: 'POST',
                    body: JSON.stringify(payload),
                  });
                }
                await fetchWorkspace();
              }}
              onUpdateSubject={async (id, payload) => {
                if (useFirestore && user) {
                  await updateFirestoreSubject(user.uid, id, payload);
                } else {
                  await apiRequest(`/api/subjects/${id}`, getToken, {
                    method: 'PUT',
                    body: JSON.stringify(payload),
                  });
                }
                await fetchWorkspace();
              }}
              onDeleteSubject={async (id) => {
                if (useFirestore && user) {
                  await deleteFirestoreSubject(user.uid, id);
                } else {
                  await apiRequest(`/api/subjects/${id}`, getToken, { method: 'DELETE' });
                }
                await fetchWorkspace();
              }}
              onAddSlot={async (payload) => {
                if (useFirestore && user) {
                  await createFirestoreTimetableSlot(user.uid, payload);
                } else {
                  await apiRequest('/api/timetable', getToken, {
                    method: 'POST',
                    body: JSON.stringify(payload),
                  });
                }
                await fetchWorkspace();
              }}
              onDeleteSlot={async (id) => {
                if (useFirestore && user) {
                  await deleteFirestoreTimetableSlot(user.uid, id);
                } else {
                  await apiRequest(`/api/timetable/${id}`, getToken, { method: 'DELETE' });
                }
                await fetchWorkspace();
              }}
              onLogAttendance={async (payload) => {
                if (useFirestore && user) {
                  await upsertFirestoreAttendanceRecord(
                    user.uid,
                    payload,
                    workspace.attendanceRecords
                  );
                } else {
                  await apiRequest('/api/attendance', getToken, {
                    method: 'POST',
                    body: JSON.stringify(payload),
                  });
                }
                await fetchWorkspace();
              }}
              onDeleteRecord={async (id) => {
                if (useFirestore && user) {
                  await deleteFirestoreAttendanceRecord(user.uid, id);
                } else {
                  await apiRequest(`/api/attendance/${id}`, getToken, { method: 'DELETE' });
                }
                await fetchWorkspace();
              }}
            />
          )}

          {activeTab === 'absence' && (
            <AbsencePlannerView
              engineInput={engineInput}
              forecasts={forecasts}
              plannedAbsences={workspace.plannedAbsences}
              onSavePlannedAbsence={async (payload) => {
                if (useFirestore && user) {
                  await createFirestorePlannedAbsence(user.uid, payload);
                } else {
                  await apiRequest('/api/planned-absences', getToken, {
                    method: 'POST',
                    body: JSON.stringify(payload),
                  });
                }
                await fetchWorkspace();
              }}
              onSavePlannedAbsencesBatch={async (entries) => {
                if (useFirestore && user) {
                  await batchCreateFirestorePlannedAbsences(user.uid, entries);
                } else {
                  await apiRequest('/api/planned-absences/batch', getToken, {
                    method: 'POST',
                    body: JSON.stringify({ entries }),
                  });
                }
                await fetchWorkspace();
              }}
              onCancelPlannedAbsence={async (id) => {
                if (useFirestore && user) {
                  await updateFirestorePlannedAbsence(user.uid, id, { status: 'cancelled' });
                } else {
                  await apiRequest(`/api/planned-absences/${id}`, getToken, {
                    method: 'PATCH',
                    body: JSON.stringify({ status: 'cancelled' }),
                  });
                }
                await fetchWorkspace();
              }}
              onReactivatePlannedAbsence={async (id) => {
                if (useFirestore && user) {
                  await updateFirestorePlannedAbsence(user.uid, id, { status: 'active' });
                } else {
                  await apiRequest(`/api/planned-absences/${id}`, getToken, {
                    method: 'PATCH',
                    body: JSON.stringify({ status: 'active' }),
                  });
                }
                await fetchWorkspace();
              }}
              onDeletePlannedAbsence={async (id) => {
                if (useFirestore && user) {
                  await deleteFirestorePlannedAbsence(user.uid, id);
                } else {
                  await apiRequest(`/api/planned-absences/${id}`, getToken, { method: 'DELETE' });
                }
                await fetchWorkspace();
              }}
            />
          )}

          {activeTab === 'productivity' && (
            <ProductivityView
              engineInput={engineInput}
              productivityEvents={workspace.productivityEvents}
              googleCalendarEvents={googleCalendarEvents}
              notificationPrefs={workspace.profile.notificationPrefs || DEFAULT_NOTIFICATION_PREFS}
              calendarConnected={calendarConnected}
              syncingCalendar={syncingCalendar}
              lastCalendarSyncAt={lastCalendarSyncAt}
              calendarError={calendarError}
              onClearCalendarError={clearCalendarError}
              calendarSyncMessage={calendarSyncMessage}
              emailScanBusy={emailScanBusy}
              lastEmailScanAt={lastEmailScanAt}
              emailAnalysis={emailAnalysis}
              emailError={emailError}
              onSavePhonePrefs={async (patch) => {
                const updatedPrefs = {
                  ...(workspace.profile.notificationPrefs || DEFAULT_NOTIFICATION_PREFS),
                  ...patch,
                };
                if (useFirestore && user) {
                  await updateFirestoreProfile(
                    user.uid,
                    user.email || '',
                    user.displayName || workspace.profile.name,
                    { notificationPrefs: updatedPrefs }
                  );
                } else {
                  await apiRequest('/api/profile', getToken, {
                    method: 'PUT',
                    body: JSON.stringify({ notificationPrefs: updatedPrefs }),
                  });
                }
                await fetchWorkspace();
              }}
              onNavigateTab={(tab) => setActiveTab(tab as NavTab)}
              onScanEmails={handleScanEmails}
              onAnalyzeManualEmails={handleAnalyzeManualEmails}
              onApplyEmailFixes={handleApplyEmailFixes}
              onUndoEmailFixes={handleUndoLastEmailFixes}
              canUndoEmailFixes={Boolean(lastAppliedEmailUndo)}
              undoEmailFixCount={lastAppliedEmailUndo?.appliedCount ?? 0}
              undoingEmailFixes={undoingEmailFixes}
              onDismissEmailFix={handleDismissEmailFix}
              onConnectGoogleCalendar={handleConnectGoogleCalendar}
              onSyncGoogleCalendar={() => syncWithGoogleCalendar()}
              onRequestGoogleCalendarSync={(req) => setPendingCalendarRequest(req)}
              onAskAgent={async (payload) => {
                const res = await apiRequest<{
                  reply: string;
                  executedActions: Array<{ type: string; summary: string }>;
                  blockedActions: Array<{ type: string; reason: string }>;
                  pendingCalendarSyncs: Array<{
                    title: string;
                    date: string;
                    startTime: string;
                    endTime: string;
                    notes: string;
                    productivityId?: number;
                  }>;
                  clientMutations?: AgentClientMutation[];
                }>('/api/productivity/agent', getToken, {
                  method: 'POST',
                  body: JSON.stringify({
                    ...payload,
                    ...(useFirestore
                      ? {
                          workspaceSnapshot: {
                            profile: workspace.profile,
                            subjects: workspace.subjects,
                            timetableSlots: workspace.timetableSlots,
                            academicEvents: workspace.academicEvents,
                            attendanceRecords: workspace.attendanceRecords,
                            plannedAbsences: workspace.plannedAbsences,
                            productivityEvents: workspace.productivityEvents,
                          },
                        }
                      : {}),
                  }),
                });

                const finalPendingSyncs = [...(res.pendingCalendarSyncs || [])];
                let mutated = Boolean(res.executedActions && res.executedActions.length > 0);

                if (useFirestore && user && res.clientMutations && res.clientMutations.length > 0) {
                  for (const m of res.clientMutations) {
                    if (m.type === 'create_productivity_block' && m.payload) {
                      const created = await createFirestoreProductivityEvent(
                        user.uid,
                        m.payload as Omit<ProductivityEvent, 'id' | 'userId'>
                      );
                      if (m.syncToGoogleCalendar) {
                        finalPendingSyncs.push({
                          title: created.title,
                          date: created.date,
                          startTime: created.startTime,
                          endTime: created.endTime,
                          notes: created.notes,
                          productivityId: created.id,
                        });
                      }
                      mutated = true;
                    } else if (m.type === 'create_planned_absence' && m.payload) {
                      await createFirestorePlannedAbsence(
                        user.uid,
                        m.payload as {
                          date: string;
                          subjectId: number | null;
                          slotId: number | null;
                          reason?: string;
                          status?: string;
                        }
                      );
                      mutated = true;
                    } else if (
                      m.type === 'update_subject_credits' &&
                      m.subjectId &&
                      m.credits
                    ) {
                      await updateFirestoreSubject(user.uid, m.subjectId, {
                        credits: m.credits,
                      });
                      mutated = true;
                    }
                  }
                }

                if (mutated) {
                  await fetchWorkspace();
                }

                return {
                  reply: res.reply,
                  executedActions: res.executedActions || [],
                  blockedActions: res.blockedActions || [],
                  pendingCalendarSyncs: finalPendingSyncs,
                };
              }}
              onSearchLiveEvents={async (payload) => {
                return apiRequest('/api/productivity/search-events', getToken, {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
              }}
              onMarkSafeLeave={async (targetDate, reason) => {
                if (useFirestore && user) {
                  await createFirestorePlannedAbsence(user.uid, {
                    date: targetDate,
                    subjectId: null,
                    slotId: null,
                    reason,
                  });
                } else {
                  await apiRequest('/api/planned-absences', getToken, {
                    method: 'POST',
                    body: JSON.stringify({
                      date: targetDate,
                      subjectId: null,
                      slotId: null,
                      reason,
                    }),
                  });
                }
                await fetchWorkspace();
              }}
              onCreateProductivity={async (payload) => {
                const created = await createProductivityItem(payload);
                await fetchWorkspace();
                return created;
              }}
              onUpdateProductivity={async (id, patch) => {
                await saveProductivityUpdate(id, patch);
                await fetchWorkspace();
              }}
              onToggleComplete={async (ev) => {
                const nextCompleted = !ev.completed;
                await saveProductivityUpdate(ev.id, { completed: nextCompleted });
                await fetchWorkspace();
                const linkedGcal =
                  googleCalendarEvents.find(
                    (g) => g.attendwiseProdId === ev.id || ev.notes.includes(`[GCal:${g.id}]`)
                  );
                if (linkedGcal && calendarConnected) {
                  setPendingCalendarRequest({
                    mode: 'update',
                    title: ev.title,
                    date: ev.date,
                    startTime: ev.startTime,
                    endTime: ev.endTime,
                    description: ev.notes,
                    attendwiseProdId: ev.id,
                    gcalEventId: linkedGcal.id,
                    completed: nextCompleted,
                  });
                }
              }}
              onDeleteProductivity={async (id) => {
                if (useFirestore && user) {
                  await deleteFirestoreProductivityEvent(user.uid, id);
                } else {
                  await apiRequest(`/api/productivity/${id}`, getToken, { method: 'DELETE' });
                }
                await fetchWorkspace();
              }}
              onDeleteMultipleProductivity={async (ids) => {
                for (const id of ids) {
                  if (useFirestore && user) {
                    await deleteFirestoreProductivityEvent(user.uid, id);
                  } else {
                    await apiRequest(`/api/productivity/${id}`, getToken, { method: 'DELETE' });
                  }
                }
                await fetchWorkspace();
              }}
            />
          )}

          {activeTab === 'analytics' && (
            <AnalyticsView
              forecasts={forecasts}
              attendanceRecords={workspace.attendanceRecords}
              defaultMinAttendance={workspace.profile.defaultMinAttendance}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              profile={workspace.profile}
              overallPercentage={overallSummary.overallPercentage}
              semesterArchives={workspace.semesterArchives}
              onRefreshWorkspace={async () => {
                await fetchWorkspace();
              }}
              onCheckCampusProximity={handleCheckCampusProximity}
              onReopenOnboarding={() => setForceOnboarding(true)}
            />
          )}
        </main>
      </div>

      {/* Mandatory Confirmation Dialog before mutating Google Calendar */}
      {pendingCalendarRequest && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="aw-card-3d w-full max-w-md p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-ink">
                  {pendingCalendarRequest.mode === 'update'
                    ? 'Confirm Google Calendar Update'
                    : 'Confirm Add to Google Calendar'}
                </h3>
                <p className="text-xs text-muted mt-0.5">
                  Review event details before modifying your Google Primary Calendar.
                </p>
              </div>
              <button
                type="button"
                disabled={confirmingCalendarWrite}
                onClick={() => setPendingCalendarRequest(null)}
                className="p-1 text-muted hover:text-ink"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 rounded-md bg-subtle/70 border border-rule space-y-1.5 text-xs">
              <div>
                <span className="text-muted">Event:</span>{' '}
                <span className="font-semibold text-ink">{pendingCalendarRequest.title}</span>
              </div>
              <div className="font-mono tabular-nums">
                <span className="text-muted font-sans">Date &amp; Time:</span>{' '}
                {pendingCalendarRequest.date} · {pendingCalendarRequest.startTime}–
                {pendingCalendarRequest.endTime}
              </div>
              <div>
                <span className="text-muted">Calendar:</span> Primary Google Calendar
              </div>
              {pendingCalendarRequest.completed !== undefined && (
                <div>
                  <span className="text-muted">Status:</span>{' '}
                  {pendingCalendarRequest.completed ? 'Completed ([Done])' : 'Scheduled'}
                </div>
              )}
              {pendingCalendarRequest.description && (
                <div className="text-muted pt-1 break-words">
                  {pendingCalendarRequest.description}
                </div>
              )}
            </div>

            {!calendarConnected && (
              <p className="text-[11px] text-warn">
                Confirming via API opens a Google authorization popup (available to your owner/tester Gmail accounts), or use &ldquo;Open in Google Calendar&rdquo; below to add it directly on any Gmail account without OAuth setup.
              </p>
            )}

            {calendarError && (
              <div className="p-2.5 text-[11px] text-crit bg-crit-soft border border-crit/30 rounded-md">
                {calendarError}
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={confirmingCalendarWrite}
                onClick={() => setPendingCalendarRequest(null)}
                className="px-3.5 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md"
              >
                Cancel
              </button>
              <a
                href={buildGoogleCalendarTemplateUrl({
                  title: pendingCalendarRequest.title,
                  date: pendingCalendarRequest.date,
                  startTime: pendingCalendarRequest.startTime,
                  endTime: pendingCalendarRequest.endTime,
                  description: pendingCalendarRequest.description,
                })}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setPendingCalendarRequest(null)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-accent bg-accent-soft border border-accent/30 hover:bg-accent-soft/80 rounded-md"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open in Google Calendar
              </a>
              <button
                type="button"
                disabled={confirmingCalendarWrite}
                onClick={handleConfirmGoogleCalendarWrite}
                className="px-4 py-2 text-xs font-semibold aw-btn-3d disabled:opacity-50"
              >
                {confirmingCalendarWrite
                  ? 'Saving…'
                  : pendingCalendarRequest.mode === 'update'
                  ? 'Confirm & Update'
                  : 'Confirm & Add Event'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AttendWiseShell />
      </AuthProvider>
    </ErrorBoundary>
  );
}
