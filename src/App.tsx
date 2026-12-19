import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Bell,
  BookOpen,
  Calendar,
  CalendarOff,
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
    }
  }, [user, fetchWorkspace]);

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
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC]">
        <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] text-slate-900 flex flex-col">
        {/* Top Bar Contract: Brand wordmark — 3 clean single-line nav links — 1 primary CTA */}
        <header className="sticky top-0 z-30 bg-[#F5F7FA]/95 backdrop-blur-sm border-b border-slate-200/80">
          <div className="max-w-6xl w-full mx-auto px-6 h-16 flex items-center justify-between gap-8">
            <a
              href="#top"
              className="text-lg font-bold tracking-tight text-slate-950 font-display whitespace-nowrap shrink-0"
            >
              AttendWise
            </a>

            <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
              <a
                href="#capabilities"
                className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
              >
                Capabilities
              </a>
              <a
                href="#forecasting"
                className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
              >
                Forecasting
              </a>
              <a
                href="#planner"
                className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
              >
                Planner
              </a>
            </nav>

            <div className="shrink-0 flex items-center gap-2">
              <button
                type="button"
                onClick={signInAsDemoUser}
                className="px-4 py-2 text-xs font-semibold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                ⚡ Demo Mode
              </button>
              <button
                type="button"
                onClick={signInWithGoogle}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Sign in with Google
              </button>
            </div>
          </div>
        </header>

        <main id="top" className="flex-1">
          {/* Editorial Split Hero */}
          <section className="max-w-6xl w-full mx-auto px-6 pt-12 pb-16 lg:pt-16 lg:pb-20">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
              <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
                <p className="text-xs font-medium text-blue-700">
                  Academic Term Planning &amp; Attendance Forecasting
                </p>

                <h1 className="font-display text-[clamp(2.25rem,3.6vw,3.35rem)] font-bold text-slate-950 tracking-tight leading-[1.08] text-balance">
                  Protect your attendance and plan your semester with mathematical clarity.
                </h1>

                <p className="text-base text-slate-600 leading-relaxed max-w-xl">
                  AttendWise pairs your weekly college timetable and academic calendar with exact subject-wise absence calculations, holiday exclusions, and dedicated time blocks for personal projects.
                </p>

                {authError && (
                  <div className="p-3.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg max-w-md">
                    {authError}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={signInAsDemoUser}
                    className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg shadow-xs transition-colors whitespace-nowrap"
                  >
                    ⚡ Continue in Demo Mode
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={signInWithGoogle}
                    className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg shadow-xs transition-colors whitespace-nowrap"
                  >
                    Sign in with Google
                  </button>
                </div>

                <div className="pt-4 border-t border-slate-200/80 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                  <span>Timetable &amp; Calendar OCR</span>
                  <span aria-hidden="true">·</span>
                  <span>Per-Subject 75%+ Rules</span>
                  <span aria-hidden="true">·</span>
                  <span>Campus Check-In Aid</span>
                </div>
              </div>

              <div className="lg:col-span-6">
                <div className="relative h-full min-h-[300px] lg:min-h-[420px] rounded-2xl overflow-hidden border border-slate-200 bg-gradient-to-br from-slate-900 via-slate-800 to-blue-950">
                  <img
                    src={heroStudyImg}
                    alt="Sunlit university study table with notebook and campus courtyard view"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/20 to-transparent" />
                  <div className="absolute bottom-0 inset-x-0 p-6 sm:p-7 text-white">
                    <div className="text-xs font-mono text-slate-300">
                      Built for university schedules
                    </div>
                    <p className="text-base font-display font-semibold mt-1 text-balance">
                      From scanned timetable PDFs to exact safe-skip margins in one workspace.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Capabilities Architecture */}
          <section id="capabilities" className="bg-white border-y border-slate-200 py-16">
            <div className="max-w-6xl w-full mx-auto px-6 space-y-10">
              <div className="max-w-2xl space-y-2">
                <h2 className="text-2xl font-bold font-display text-slate-950 tracking-tight text-balance">
                  Designed around real college calendars and institutional rules.
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Every projection accounts for holidays, special working-day substitutions, cancelled lectures, and custom per-subject minimum thresholds.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-stretch">
                <div className="md:col-span-5 bg-[#F5F7FA] border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-4">
                  <div className="space-y-2">
                    <div className="text-xs font-mono text-blue-700 font-semibold">01.</div>
                    <h3 className="text-lg font-semibold font-display text-slate-900">
                      Timetable &amp; Academic Calendar Extraction
                    </h3>
                    <p className="text-sm text-slate-600 leading-relaxed">
                      Upload timetable photos, PDFs, or Excel spreadsheets alongside your college calendar. Review and refine extracted slots, holidays, and exam windows before saving.
                    </p>
                  </div>
                  <div className="pt-3 border-t border-slate-200 text-xs text-slate-500">
                    Supports PNG, JPG, PDF, XLSX, CSV, or pasted text
                  </div>
                </div>

                <div
                  id="forecasting"
                  className="md:col-span-4 bg-slate-950 text-white border border-slate-900 rounded-xl p-6 flex flex-col justify-between space-y-4"
                >
                  <div className="space-y-2">
                    <div className="text-xs font-mono text-blue-300 font-semibold">02.</div>
                    <h3 className="text-lg font-semibold font-display">
                      Exact Absence Forecasting
                    </h3>
                    <p className="text-sm text-slate-300 leading-relaxed">
                      Simulate taking a full day off or skipping upcoming classes. See immediate percentage shifts, semester-end standing, and exact consecutive recovery counts.
                    </p>
                  </div>
                  <div className="pt-3 border-t border-slate-800 text-xs text-slate-400">
                    Planned absences never mutate actual attendance logs
                  </div>
                </div>

                <div
                  id="planner"
                  className="md:col-span-3 bg-[#F5F7FA] border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-4"
                >
                  <div className="space-y-2">
                    <div className="text-xs font-mono text-blue-700 font-semibold">03.</div>
                    <h3 className="text-lg font-semibold font-display text-slate-900">
                      Focus &amp; Check-In
                    </h3>
                    <p className="text-sm text-slate-600 leading-relaxed">
                      Spot free days for coding and hackathons while using opt-in campus proximity prompts during class hours.
                    </p>
                  </div>
                  <div className="pt-3 border-t border-slate-200 text-xs text-slate-500">
                    21-day free-day explorer
                  </div>
                </div>
              </div>
            </div>
          </section>
        </main>

        <footer className="max-w-6xl w-full mx-auto px-6 py-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-500">
          <span className="font-semibold text-slate-800 font-display">AttendWise</span>
          <span>Smart Attendance Tracking &amp; Academic Productivity Planner</span>
        </footer>
      </div>
    );
  }

  if (loadingWorkspace && !workspace) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC]">
        <div className="text-center space-y-2">
          <Loader2 className="w-6 h-6 animate-spin text-blue-600 mx-auto" />
          <p className="text-xs text-slate-500">Loading your AttendWise semester...</p>
        </div>
      </div>
    );
  }

  if (workspaceError && !workspace) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] p-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 max-w-md w-full space-y-3 text-center">
          <p className="text-sm font-semibold text-slate-900">Unable to load workspace</p>
          <p className="text-xs text-red-600">{workspaceError}</p>
          <button
            type="button"
            onClick={fetchWorkspace}
            className="px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg"
          >
            Retry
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
    <div className="min-h-screen bg-[#F5F7FA] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 bg-white border-r border-slate-200/90 shrink-0 sticky top-0 h-screen">
        <div className="px-5 h-16 border-b border-slate-100 flex items-center gap-2.5">
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <rect width="24" height="24" rx="6" fill="#1D4ED8" />
            <path
              d="M7.5 12.5L10.5 15.5L16.5 9"
              stroke="white"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="text-lg font-bold tracking-tight text-slate-950 font-display whitespace-nowrap">
            AttendWise
          </span>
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
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-[13px] transition-all duration-150 whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-700 font-semibold'
                    : 'text-slate-600 font-medium hover:bg-slate-50 hover:text-slate-950'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-400'}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-100 space-y-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-slate-900 text-white font-display font-semibold text-xs flex items-center justify-center shrink-0">
              {displayInitial}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 truncate">
                {workspace.profile.name || user.displayName || 'Student'}
              </div>
              <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={logout}
            className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[80%] bg-white h-full border-r border-slate-200 flex flex-col z-10">
            <div className="px-5 h-14 border-b border-slate-100 flex items-center justify-between">
              <span className="text-base font-bold text-slate-950 font-display">AttendWise</span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-800 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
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
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-medium whitespace-nowrap ${
                      active ? 'bg-blue-50 text-blue-700 font-semibold' : 'text-slate-600'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-100">
              <button
                type="button"
                onClick={logout}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-red-700"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 lg:h-16 bg-white/95 backdrop-blur-xs border-b border-slate-200/90 px-4 sm:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-1.5 text-slate-600 hover:bg-slate-100 rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-xs text-slate-500 truncate">
              AttendWise /{' '}
              <span className="font-semibold text-slate-900 capitalize">
                {NAV_ITEMS.find((n) => n.id === activeTab)?.label}
              </span>
            </div>
          </div>

          <div className="relative flex items-center gap-4 shrink-0">
            <button
              type="button"
              onClick={() => setNotifDrawerOpen((o) => !o)}
              aria-label="Notifications"
              className="relative p-2 text-slate-600 hover:bg-slate-100 rounded-lg"
            >
              <Bell className="w-4 h-4" />
              {notifications.length > 0 && (
                <span className="absolute -top-0.5 -right-0.5 text-[10px] font-mono font-bold text-white bg-blue-600 rounded px-1 leading-tight">
                  {notifications.length}
                </span>
              )}
            </button>

            {notifDrawerOpen && (
              <div className="absolute right-0 top-12 w-80 sm:w-96 bg-white border border-slate-200 rounded-xl shadow-lg z-40 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    Notifications ({notifications.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setNotifDrawerOpen(false)}
                    className="text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {notifications.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500">No active notifications.</p>
                ) : (
                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                    {notifications.map((n) => (
                      <div key={n.id} className="p-3.5 space-y-0.5">
                        <div className="text-xs font-semibold text-slate-900">{n.title}</div>
                        <p className="text-xs text-slate-600">{n.message}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto space-y-4">
          {locationBannerMsg && (
            <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between text-xs text-slate-700">
              <span>{locationBannerMsg}</span>
              <button
                type="button"
                onClick={() => setLocationBannerMsg(null)}
                className="text-slate-400 hover:text-slate-700"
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
