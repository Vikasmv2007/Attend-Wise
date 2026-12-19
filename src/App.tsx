import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Bell,
  BookOpen,
  Calendar,
  CalendarOff,
  Home,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Rocket,
  Settings,
  X,
} from 'lucide-react';
import heroStudyImg from './assets/images/landing_study_desk_1796314211140.jpg';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { apiRequest } from './lib/apiClient.ts';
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
  findActiveClassWindow,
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
import { OnboardingWizard } from './components/OnboardingWizard.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { CalendarView } from './components/CalendarView.tsx';
import { AttendanceView } from './components/AttendanceView.tsx';
import { AbsencePlannerView } from './components/AbsencePlannerView.tsx';
import { ProductivityView } from './components/ProductivityView.tsx';
import { AnalyticsView } from './components/AnalyticsView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { ThemeToggle } from './components/ThemeToggle.tsx';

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

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'calendar', label: 'Calendar', icon: Calendar },
  { id: 'attendance', label: 'Attendance', icon: BookOpen },
  { id: 'absence', label: 'Absence Planner', icon: CalendarOff },
  { id: 'productivity', label: 'Productivity', icon: Rocket },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

function AttendWiseShell() {
  const { user, loading: authLoading, authError, signInWithGoogle, signInAsDemoUser, logout, getToken } = useAuth();
  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [forceOnboarding, setForceOnboarding] = useState(false);
  const [showLanding, setShowLanding] = useState(false);

  const [locationPromptSession, setLocationPromptSession] =
    useState<CalendarSessionInstance | null>(null);
  const [locationBannerMsg, setLocationBannerMsg] = useState<string | null>(null);

  const todayDate = getLocalTodayISO();

  const fetchWorkspace = useCallback(async () => {
    if (!user) return;
    setLoadingWorkspace(true);
    setWorkspaceError(null);
    try {
      const data = await apiRequest<WorkspacePayload>('/api/bootstrap', getToken);
      setWorkspace({
        ...data,
        profile: {
          ...data.profile,
          notificationPrefs: data.profile.notificationPrefs || DEFAULT_NOTIFICATION_PREFS,
          locationSettings: data.profile.locationSettings || DEFAULT_LOCATION_SETTINGS,
        },
      });
    } catch (err: unknown) {
      setWorkspaceError(err instanceof Error ? err.message : 'Failed to load workspace.');
    } finally {
      setLoadingWorkspace(false);
    }
  }, [user, getToken]);

  useEffect(() => {
    if (user) {
      fetchWorkspace();
    } else {
      setWorkspace(null);
      setShowLanding(false);
    }
  }, [user, fetchWorkspace]);

  const handleEnterDemo = useCallback(async () => {
    setShowLanding(false);
    await signInAsDemoUser();
    if (!window.history.state?.awWorkspace) {
      window.history.pushState({ awWorkspace: true }, '', '#workspace');
    }
  }, [signInAsDemoUser]);

  const handleReturnToLanding = useCallback(async () => {
    setMobileNavOpen(false);
    setNotifDrawerOpen(false);
    setForceOnboarding(false);
    const isDemo = Boolean(localStorage.getItem('attendwise_demo_token'));
    if (window.history.state?.awWorkspace) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    if (isDemo) {
      await logout();
      setShowLanding(false);
    } else {
      setShowLanding(true);
    }
  }, [logout]);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      if (!user || event.state?.awWorkspace) return;
      const isDemo = Boolean(localStorage.getItem('attendwise_demo_token'));
      setMobileNavOpen(false);
      setNotifDrawerOpen(false);
      setForceOnboarding(false);
      if (isDemo) {
        void logout();
        setShowLanding(false);
      } else {
        setShowLanding(true);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [user, logout]);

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

  const handleCheckCampusProximity = useCallback(async () => {
    if (!workspace) return;
    const loc = workspace.profile.locationSettings;
    setLocationBannerMsg(null);
    if (!loc.enabled || loc.lat === null || loc.lng === null) {
      setLocationBannerMsg('Set your campus coordinates in Settings first to use location check-in.');
      return;
    }

    const activeClass = findActiveClassWindow(todaySessions);
    if (loc.askOnlyDuringClass && !activeClass) {
      setLocationBannerMsg(
        'No scheduled class is currently active within the ±15 min check-in window.'
      );
      return;
    }

    try {
      const coords = await requestBrowserCoordinates();
      const dist = computeDistanceMeters(coords.lat, coords.lng, loc.lat, loc.lng);
      const effectiveRadius = loc.radiusMeters + Math.min(100, coords.accuracy);
      if (dist <= effectiveRadius) {
        if (activeClass) {
          setLocationPromptSession(activeClass);
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try {
              new Notification(`AttendWise: ${activeClass.subjectName}`, {
                body: `Your ${activeClass.subjectName} class is scheduled now. Are you attending this class?`,
              });
            } catch {
              // Some embedded/mobile environments block Notification constructor
            }
          }
        } else {
          setLocationBannerMsg(
            `You are inside ${loc.collegeName || 'campus'} (${Math.round(dist)}m from center).`
          );
        }
      } else {
        setLocationPromptSession(null);
        setLocationBannerMsg(
          `You are ${Math.round(dist)}m away from ${loc.collegeName || 'campus'} (geofence ${loc.radiusMeters}m).`
        );
      }
    } catch (err: unknown) {
      setLocationBannerMsg(err instanceof Error ? err.message : 'Unable to check campus location.');
    }
  }, [workspace, todaySessions]);

  // Action handlers
  const handleMarkAttendance = async (
    sess: CalendarSessionInstance,
    status: 'attended' | 'missed' | 'cancelled',
    method: 'manual' | 'location_assisted' = 'manual'
  ) => {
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
    if (locationPromptSession?.key === sess.key) {
      setLocationPromptSession(null);
    }
    await fetchWorkspace();
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-canvas">
        <Loader2 className="w-6 h-6 animate-spin text-accent" />
      </div>
    );
  }

  if (!user || showLanding) {
    return (
      <div className="min-h-screen bg-canvas text-ink flex flex-col">
        {/* Top Bar: Wordmark — Navigation — Action */}
        <header className="sticky top-0 z-30 bg-surface/80 backdrop-blur-xl border-b border-rule/80">
          <div className="max-w-6xl w-full mx-auto px-6 h-16 flex items-center justify-between gap-8">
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
              {user ? (
                <button
                  type="button"
                  onClick={() => {
                    setShowLanding(false);
                    if (!window.history.state?.awWorkspace) {
                      window.history.pushState({ awWorkspace: true }, '', '#workspace');
                    }
                  }}
                  className="aw-btn-3d px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  Open workspace
                </button>
              ) : (
                <button
                  type="button"
                  onClick={signInWithGoogle}
                  className="aw-btn-3d px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  Sign in with Google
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
                    Smart semester forecasting · Live attendance ledger
                  </p>

                  <h1 className="font-display text-[clamp(2.35rem,4.1vw,3.65rem)] font-bold text-ink tracking-[-0.025em] leading-[1.06] text-balance">
                    Know how many classes you can skip before the semester catches up.
                  </h1>

                  <p className="text-[16px] text-muted leading-[1.6] max-w-[54ch]">
                    Upload your weekly timetable and college calendar. AttendWise strips out holidays, tracks every lecture against your minimum requirement, and tells you the exact number of safe absences left in each course.
                  </p>

                  {authError && (
                    <div className="aw-tile-coral p-3.5 text-xs text-crit font-medium max-w-md">
                      {authError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3.5 pt-1">
                    {user ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setShowLanding(false);
                            if (!window.history.state?.awWorkspace) {
                              window.history.pushState({ awWorkspace: true }, '', '#workspace');
                            }
                          }}
                          className="aw-btn-3d px-6 py-3 text-sm font-semibold whitespace-nowrap"
                        >
                          Continue to workspace
                        </button>
                        <button
                          type="button"
                          onClick={logout}
                          className="aw-btn-3d-secondary px-6 py-3 text-sm font-semibold whitespace-nowrap"
                        >
                          Sign out
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={handleEnterDemo}
                          className="aw-btn-3d px-6 py-3 text-sm font-semibold whitespace-nowrap"
                        >
                          Open demo mode
                        </button>
                        <button
                          type="button"
                          onClick={signInWithGoogle}
                          className="aw-btn-3d-secondary px-6 py-3 text-sm font-semibold whitespace-nowrap"
                        >
                          Sign in with Google
                        </button>
                      </>
                    )}
                  </div>

                  <p className="text-xs text-muted pt-1 max-w-[52ch]">
                    Works with timetable PDFs, spreadsheet exports, and photos. Syncs across devices when signed in with Google.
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
                  Scan upcoming weeks for low-load days to block coding sprints or project work. Turn on optional campus proximity checks to confirm class attendance faster.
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
          <button
            type="button"
            onClick={fetchWorkspace}
            className="px-4 py-2 text-xs font-semibold text-accent-ink bg-accent hover:bg-accent-hover rounded-md transition-colors duration-150"
          >
            Try again
          </button>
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
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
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
              </button>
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
              <div className="text-[11px] text-muted truncate">{user.email}</div>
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
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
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
                  </button>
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
              locationPromptSession={locationPromptSession}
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
              workingDays={workspace.profile.workingDays}
              semesterStartDate={workspace.profile.semesterStartDate}
              semesterEndDate={workspace.profile.semesterEndDate}
              onMarkAttendance={(sess, status) => handleMarkAttendance(sess, status)}
              onAddExtraClass={async (payload) => {
                await apiRequest('/api/attendance', getToken, {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                await fetchWorkspace();
              }}
              onCreateAcademicEvent={async (payload) => {
                await apiRequest('/api/calendar-events', getToken, {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                await fetchWorkspace();
              }}
              onImportAcademicEvents={async (events) => {
                await apiRequest('/api/calendar-events/batch', getToken, {
                  method: 'POST',
                  body: JSON.stringify({ events }),
                });
                await fetchWorkspace();
              }}
              onDeleteAcademicEvent={async (id) => {
                await apiRequest(`/api/calendar-events/${id}`, getToken, { method: 'DELETE' });
                await fetchWorkspace();
              }}
              onCreateProductivity={async (payload) => {
                await apiRequest('/api/productivity', getToken, {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                await fetchWorkspace();
              }}
              onDeleteProductivity={async (id) => {
                await apiRequest(`/api/productivity/${id}`, getToken, { method: 'DELETE' });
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
                await apiRequest('/api/subjects', getToken, {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                await fetchWorkspace();
              }}
              onUpdateSubject={async (id, payload) => {
                await apiRequest(`/api/subjects/${id}`, getToken, {
                  method: 'PUT',
                  body: JSON.stringify(payload),
                });
                await fetchWorkspace();
              }}
              onDeleteSubject={async (id) => {
                await apiRequest(`/api/subjects/${id}`, getToken, { method: 'DELETE' });
                await fetchWorkspace();
              }}
              onAddSlot={async (payload) => {
                await apiRequest('/api/timetable', getToken, {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                await fetchWorkspace();
              }}
              onDeleteSlot={async (id) => {
                await apiRequest(`/api/timetable/${id}`, getToken, { method: 'DELETE' });
                await fetchWorkspace();
              }}
              onLogAttendance={async (payload) => {
                await apiRequest('/api/attendance', getToken, {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                await fetchWorkspace();
              }}
              onDeleteRecord={async (id) => {
                await apiRequest(`/api/attendance/${id}`, getToken, { method: 'DELETE' });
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
                await apiRequest('/api/planned-absences', getToken, {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                await fetchWorkspace();
              }}
              onSavePlannedAbsencesBatch={async (entries) => {
                await apiRequest('/api/planned-absences/batch', getToken, {
                  method: 'POST',
                  body: JSON.stringify({ entries }),
                });
                await fetchWorkspace();
              }}
              onCancelPlannedAbsence={async (id) => {
                await apiRequest(`/api/planned-absences/${id}`, getToken, {
                  method: 'PATCH',
                  body: JSON.stringify({ status: 'cancelled' }),
                });
                await fetchWorkspace();
              }}
              onReactivatePlannedAbsence={async (id) => {
                await apiRequest(`/api/planned-absences/${id}`, getToken, {
                  method: 'PATCH',
                  body: JSON.stringify({ status: 'active' }),
                });
                await fetchWorkspace();
              }}
              onDeletePlannedAbsence={async (id) => {
                await apiRequest(`/api/planned-absences/${id}`, getToken, { method: 'DELETE' });
                await fetchWorkspace();
              }}
            />
          )}

          {activeTab === 'productivity' && (
            <ProductivityView
              engineInput={engineInput}
              productivityEvents={workspace.productivityEvents}
              onCreateProductivity={async (payload) => {
                await apiRequest('/api/productivity', getToken, {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                await fetchWorkspace();
              }}
              onToggleComplete={async (ev) => {
                await apiRequest(`/api/productivity/${ev.id}`, getToken, {
                  method: 'PUT',
                  body: JSON.stringify({ completed: !ev.completed }),
                });
                await fetchWorkspace();
              }}
              onDeleteProductivity={async (id) => {
                await apiRequest(`/api/productivity/${id}`, getToken, { method: 'DELETE' });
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
              onRefreshWorkspace={fetchWorkspace}
              onCheckCampusProximity={handleCheckCampusProximity}
              onReopenOnboarding={() => setForceOnboarding(true)}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AttendWiseShell />
    </AuthProvider>
  );
}
