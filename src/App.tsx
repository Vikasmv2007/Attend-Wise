import { useCallback, useEffect, useMemo, useState } from 'react';
import {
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
  const { user, loading: authLoading, authError, signInWithGoogle, logout, getToken } = useAuth();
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
      <div className="min-h-screen bg-[#F8FAFC] flex flex-col justify-between px-6 py-10">
        <header className="max-w-5xl w-full mx-auto flex items-center justify-between">
          <span className="text-lg font-bold tracking-tight text-slate-900">AttendWise</span>
          <button
            type="button"
            onClick={signInWithGoogle}
            className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
          >
            Sign in with Google
          </button>
        </header>

        <main className="max-w-5xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-10 items-center py-12">
          <div className="lg:col-span-7 space-y-5">
            <h1 className="text-4xl font-bold text-slate-900 tracking-tight leading-tight text-balance">
              Plan your semester, protect your attendance, and organize personal projects.
            </h1>
            <p className="text-base text-slate-600 leading-relaxed max-w-xl">
              AttendWise combines a Google Calendar-style timetable, subject-wise attendance tracking, mathematical absence forecasting, and a personal productivity planner built around your college academic calendar.
            </p>
            {authError && (
              <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg max-w-md">
                {authError}
              </div>
            )}
            <div className="pt-2">
              <button
                type="button"
                onClick={signInWithGoogle}
                className="px-6 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
              >
                Continue with Google
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">Core Capabilities</h2>
            <div className="divide-y divide-slate-100 text-xs space-y-3">
              <div className="pt-1">
                <div className="font-semibold text-slate-800">Timetable &amp; Calendar Import</div>
                <p className="text-slate-500 mt-0.5">
                  Upload timetable images, PDFs, or Excel sheets and verify extracted slots before saving.
                </p>
              </div>
              <div className="pt-3">
                <div className="font-semibold text-slate-800">Exact Absence Forecasting</div>
                <p className="text-slate-500 mt-0.5">
                  Accounts for remaining scheduled classes, holidays, special working days, and custom 75%+ subject thresholds.
                </p>
              </div>
              <div className="pt-3">
                <div className="font-semibold text-slate-800">Productivity &amp; Campus Check-In</div>
                <p className="text-slate-500 mt-0.5">
                  Find free days for hackathons and coding alongside opt-in location-assisted class confirmation.
                </p>
              </div>
            </div>
          </div>
        </main>

        <footer className="max-w-5xl w-full mx-auto text-xs text-slate-500">
          AttendWise · Smart Attendance &amp; Academic Productivity Planner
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

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 bg-white border-r border-slate-200 shrink-0 sticky top-0 h-screen">
        <div className="px-5 h-16 border-b border-slate-100 flex items-center">
          <span className="text-lg font-bold tracking-tight text-slate-900 font-display">
            AttendWise
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-700 font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-100 space-y-3">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 truncate">
              {workspace.profile.name || user.displayName || 'Student'}
            </div>
            <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
          </div>
          <button
            type="button"
            onClick={logout}
            className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors"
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
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[80%] bg-white h-full border-r border-slate-200 flex flex-col z-10">
            <div className="px-5 h-14 border-b border-slate-100 flex items-center justify-between">
              <span className="text-base font-bold text-slate-900">AttendWise</span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="p-1 text-slate-500"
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
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-medium ${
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
        <header className="h-14 lg:h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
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
