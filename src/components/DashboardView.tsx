import { useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  Clock,
  MapPin,
  Slash,
  X,
} from 'lucide-react';
import {
  AcademicEvent,
  CalendarSessionInstance,
  GeneratedNotification,
  ProductivityEvent,
  SubjectForecast,
} from '../types/attendwise.ts';
import { LocationPromptState } from '../lib/geolocation.ts';
import { formatPct, RiskLabel } from './StatusText.tsx';

interface Props {
  studentName: string;
  collegeName: string;
  semester: string;
  todayDate: string;
  overallSummary: {
    totalConducted: number;
    totalAttended: number;
    totalMissed: number;
    totalUpcoming: number;
    totalPlannedAbsences: number;
    overallPercentage: number | null;
    projectedOverallPercentage: number | null;
    overallStatus: 'safe' | 'warning' | 'critical' | 'no_data';
    safeCount: number;
    warningCount: number;
    criticalCount: number;
  };
  forecasts: SubjectForecast[];
  todaySessions: CalendarSessionInstance[];
  upcomingHolidays: AcademicEvent[];
  upcomingProductivity: ProductivityEvent[];
  notifications: GeneratedNotification[];
  locationPrompt: LocationPromptState | null;
  locationTrackingStatus?: string | null;
  onDismissLocationPrompt?: () => void;
  onMarkAttendance: (
    session: CalendarSessionInstance,
    status: 'attended' | 'missed' | 'cancelled',
    method?: 'manual' | 'location_assisted'
  ) => Promise<void>;
  onNavigate: (tab: string) => void;
  onCheckCampusProximity?: () => Promise<void>;
  locationEnabled: boolean;
}

export function DashboardView({
  studentName,
  collegeName,
  semester,
  todayDate,
  overallSummary,
  forecasts,
  todaySessions,
  upcomingHolidays,
  upcomingProductivity,
  notifications,
  locationPrompt,
  locationTrackingStatus,
  onDismissLocationPrompt,
  onMarkAttendance,
  onNavigate,
  onCheckCampusProximity,
  locationEnabled,
}: Props) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [markError, setMarkError] = useState<string | null>(null);

  const handleMark = async (
    sess: CalendarSessionInstance,
    status: 'attended' | 'missed' | 'cancelled',
    method: 'manual' | 'location_assisted' = 'manual'
  ) => {
    setBusyKey(sess.key);
    setMarkError(null);
    try {
      await onMarkAttendance(sess, status, method);
    } catch (err: unknown) {
      setMarkError(err instanceof Error ? err.message : 'Failed to save attendance update.');
    } finally {
      setBusyKey(null);
    }
  };

  const pct = overallSummary.overallPercentage ?? 0;
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const dashOffset =
    circumference - (Math.min(100, Math.max(0, pct)) / 100) * circumference;

  const ringStrokeClass =
    overallSummary.overallStatus === 'critical'
      ? 'stroke-crit'
      : overallSummary.overallStatus === 'warning'
      ? 'stroke-warn'
      : overallSummary.overallStatus === 'safe'
      ? 'stroke-safe'
      : 'stroke-accent';

  const statusText =
    overallSummary.overallStatus === 'critical'
      ? 'Below target'
      : overallSummary.overallStatus === 'warning'
      ? 'Near limit'
      : overallSummary.overallStatus === 'safe'
      ? 'On track'
      : 'No classes yet';

  const statusColorClass =
    overallSummary.overallStatus === 'critical'
      ? 'text-crit'
      : overallSummary.overallStatus === 'warning'
      ? 'text-warn'
      : overallSummary.overallStatus === 'safe'
      ? 'text-safe'
      : 'text-muted';

  const conductedTotal = overallSummary.totalConducted;
  const attendedRatio =
    conductedTotal > 0
      ? Math.min(100, (overallSummary.totalAttended / conductedTotal) * 100)
      : 0;

  return (
    <div className="space-y-8">
      {/* Page Heading */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[28px] font-bold text-ink tracking-[-0.02em] font-display leading-tight">
            {studentName ? `${studentName}'s attendance` : 'Attendance overview'}
          </h1>
          <p className="text-xs text-muted mt-1">
            {[collegeName || 'Current term', semester, todayDate]
              .filter(Boolean)
              .join(', ')}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {locationEnabled && onCheckCampusProximity && (
            <button
              type="button"
              onClick={onCheckCampusProximity}
              className="aw-btn-3d-secondary inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold whitespace-nowrap"
            >
              <MapPin className="w-3.5 h-3.5 text-accent" />
              Check location
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('absence')}
            className="aw-btn-3d px-4 py-2.5 text-xs font-semibold whitespace-nowrap"
          >
            Simulate absence
          </button>
        </div>
      </div>

      {markError && (
        <div className="p-3 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md flex items-center justify-between gap-2">
          <span>{markError}</span>
          <button
            type="button"
            onClick={() => setMarkError(null)}
            aria-label="Dismiss attendance error"
            className="text-crit/80 hover:text-crit"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Live Class-Time Location Confirmation Banner */}
      {locationPrompt && (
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
              <h3 className="text-sm font-semibold text-ink font-display">
                {locationPrompt.status === 'on_campus'
                  ? `You're in class range (${locationPrompt.distanceMeters ?? 0}m from ${locationPrompt.campusName})`
                  : locationPrompt.status === 'away_from_campus'
                  ? `Live class active — ${locationPrompt.distanceMeters ?? '?'}m away from ${locationPrompt.campusName}`
                  : 'Live class active now — confirm attendance'}
              </h3>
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
              disabled={busyKey === locationPrompt.session.key}
              onClick={() =>
                handleMark(locationPrompt.session, 'attended', 'location_assisted')
              }
              className="px-3.5 py-2 text-xs font-semibold text-white bg-safe hover:opacity-90 rounded-md whitespace-nowrap transition-opacity duration-150"
            >
              Mark Present
            </button>
            <button
              type="button"
              disabled={busyKey === locationPrompt.session.key}
              onClick={() =>
                handleMark(locationPrompt.session, 'missed', 'location_assisted')
              }
              className="px-3.5 py-2 text-xs font-semibold text-white bg-crit hover:opacity-90 rounded-md whitespace-nowrap transition-opacity duration-150"
            >
              Mark Absent
            </button>
            {onDismissLocationPrompt && (
              <button
                type="button"
                onClick={onDismissLocationPrompt}
                aria-label="Dismiss class prompt"
                className="p-1.5 text-muted hover:text-ink rounded"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      )}

      {locationEnabled && locationTrackingStatus && (
        <div className="text-[11px] text-muted flex items-center gap-1.5 -mt-4">
          <MapPin className="w-3.5 h-3.5 text-accent shrink-0" />
          <span>{locationTrackingStatus}</span>
        </div>
      )}

      {/* DirectSync Executive KPI Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-5">
        {/* Dominant visual anchor: Electric Royal Blue (#0E29DE) */}
        <div className="lg:col-span-4 aw-tile-cobalt p-5 sm:p-6 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-xs font-medium text-muted">Overall attendance</div>
            <div className="mt-2 text-3xl sm:text-[38px] font-bold font-mono tabular-nums tracking-tight text-ink leading-none">
              {formatPct(overallSummary.overallPercentage)}
            </div>
            <div className={`mt-2.5 text-xs font-semibold ${statusColorClass}`}>
              {statusText}
            </div>
          </div>
          <svg
            width="80"
            height="80"
            viewBox="0 0 68 68"
            className="shrink-0"
            aria-hidden="true"
          >
            <circle
              cx="34"
              cy="34"
              r={radius}
              fill="none"
              className="stroke-subtle"
              strokeWidth="6"
            />
            <circle
              cx="34"
              cy="34"
              r={radius}
              fill="none"
              className={ringStrokeClass}
              strokeWidth="6"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={
                overallSummary.overallPercentage === null
                  ? circumference
                  : dashOffset
              }
              transform="rotate(-90 34 34)"
              style={{
                transition: 'stroke-dashoffset 280ms cubic-bezier(0.16, 1, 0.3, 1)',
                filter: 'drop-shadow(0 0 6px color-mix(in srgb, currentColor 35%, transparent))',
              }}
            />
          </svg>
        </div>

        <div className="lg:col-span-3 aw-tile-emerald p-5 sm:p-6 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-muted">Attended and missed</div>
            <div className="mt-2 flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-2xl sm:text-3xl font-bold text-ink leading-none">
                {overallSummary.totalAttended}
              </span>
              <span className="text-xs text-muted">
                of {overallSummary.totalConducted} · {overallSummary.totalMissed} missed
              </span>
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="h-2 aw-inset-track rounded-full overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${attendedRatio}%`,
                  background: 'linear-gradient(90deg, #0e29de 0%, #10b981 100%)',
                }}
              />
            </div>
            <div className="text-xs text-muted font-mono tabular-nums">
              {overallSummary.totalUpcoming} upcoming scheduled
            </div>
          </div>
        </div>

        <div className="lg:col-span-3 aw-tile-amber p-5 sm:p-6 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-muted">Courses on track</div>
            <div className="mt-2 font-mono tabular-nums text-2xl sm:text-3xl font-bold text-ink leading-none">
              {overallSummary.safeCount} of {forecasts.length}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums font-medium">
            <span className="text-safe">{overallSummary.safeCount} safe</span>
            <span aria-hidden="true" className="text-muted">·</span>
            <span className="text-warn">{overallSummary.warningCount} near</span>
            <span aria-hidden="true" className="text-muted">·</span>
            <span className="text-crit">{overallSummary.criticalCount} below</span>
          </div>
        </div>

        <div className="lg:col-span-2 aw-tile-coral p-5 sm:p-6 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-muted">Planned leave</div>
            <div className="mt-2 font-mono tabular-nums text-2xl sm:text-3xl font-bold text-ink leading-none">
              {overallSummary.totalPlannedAbsences}
            </div>
          </div>
          <div className="text-xs font-mono tabular-nums font-medium text-bronze">
            {overallSummary.projectedOverallPercentage !== null
              ? `Proj. ${overallSummary.projectedOverallPercentage.toFixed(1)}%`
              : `${upcomingHolidays.length} breaks ahead`}
          </div>
        </div>
      </section>

      {/* Main Workspace: Open hairline-divided sections */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left 8 cols: Today's Schedule + Course Ledger */}
        <div className="lg:col-span-8 space-y-8">
          <section className="space-y-3">
            <div className="flex items-end justify-between gap-4 border-b border-rule pb-3">
              <div>
                <h2 className="text-lg font-semibold text-ink font-display">
                  Today&apos;s classes
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Log attendance or cancel sessions scheduled for {todayDate}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('calendar')}
                className="text-xs font-medium text-accent hover:underline underline-offset-4 whitespace-nowrap"
              >
                Open calendar
              </button>
            </div>

            {todaySessions.length === 0 ? (
              <div className="py-10 text-center border-b border-rule">
                <Calendar className="w-5 h-5 text-muted mx-auto mb-2" />
                <p className="text-sm font-medium text-ink">No classes scheduled today</p>
                <p className="text-xs text-muted mt-1">
                  Add a focus block in Productivity to put this open day to use.
                </p>
              </div>
            ) : (
              <div className="aw-card-3d divide-y divide-rule overflow-hidden">
                {todaySessions.map((sess) => (
                  <div
                    key={sess.key}
                    className="px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 hover:bg-subtle/50 transition-colors"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <span
                        className="w-3 h-3 rounded-md mt-1.5 shrink-0 shadow-xs"
                        style={{ backgroundColor: sess.subjectColor }}
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-ink truncate">
                          {sess.subjectName}
                        </div>
                        <div className="text-xs text-muted font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3 text-accent" />
                            {sess.startTime}–{sess.endTime}
                          </span>
                          {sess.room && <span>{sess.room}</span>}
                          <span className="font-sans capitalize">{sess.sessionType}</span>
                          {sess.isPlannedAbsent && (
                            <span className="text-warn font-sans font-semibold text-[11px]">
                              · Planned absence
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busyKey === sess.key}
                        onClick={() => handleMark(sess, 'attended')}
                        className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold transition-all duration-150 ${
                          sess.status === 'attended'
                            ? 'aw-btn-3d-safe'
                            : 'aw-btn-3d-secondary hover:text-safe'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5" />
                        Attended
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === sess.key}
                        onClick={() => handleMark(sess, 'missed')}
                        className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold transition-all duration-150 ${
                          sess.status === 'missed'
                            ? 'aw-btn-3d-crit'
                            : 'aw-btn-3d-secondary hover:text-crit'
                        }`}
                      >
                        <X className="w-3.5 h-3.5" />
                        Missed
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === sess.key}
                        onClick={() => handleMark(sess, 'cancelled')}
                        title="Mark cancelled"
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors duration-150 ${
                          sess.status === 'cancelled'
                            ? 'bg-muted text-surface border-muted'
                            : 'bg-surface text-muted border-rule hover:bg-subtle hover:text-ink'
                        }`}
                      >
                        <Slash className="w-3 h-3" />
                        Cancel
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-3">
            <div className="flex items-end justify-between gap-4 border-b border-rule pb-3">
              <div>
                <h2 className="text-lg font-semibold text-ink font-display">
                  Course ledger
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Running attendance, remaining safe skips, and recovery counts
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('attendance')}
                className="text-xs font-medium text-accent hover:underline underline-offset-4 whitespace-nowrap"
              >
                Manage courses
              </button>
            </div>

            {forecasts.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted border-b border-rule">
                No courses added yet. Open Attendance to add subjects and timetable slots.
              </div>
            ) : (
              <div className="aw-card-3d overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-rule bg-subtle/80 text-muted">
                        <th className="py-3 px-4 font-semibold">Course</th>
                        <th className="py-3 px-3 font-semibold text-right">Attended</th>
                        <th className="py-3 px-3 font-semibold text-right">Current</th>
                        <th className="py-3 px-3 font-semibold text-right">Margin</th>
                        <th className="py-3 px-4 font-semibold">Standing</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule">
                      {forecasts.map((f) => (
                        <tr
                          key={f.subject.id}
                          className="hover:bg-subtle/40 transition-colors duration-150"
                        >
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2.5">
                              <span
                                className="w-2 h-2 rounded-xs shrink-0"
                                style={{ backgroundColor: f.subject.color }}
                              />
                              <div>
                                <div className="font-semibold text-ink">
                                  {f.subject.name}
                                </div>
                                <div className="text-[11px] text-muted">
                                  {f.subject.code || 'Course'}, min {f.requiredPercentage}%
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-muted">
                            {f.attended}/{f.conducted}
                          </td>
                          <td className="py-3 px-3 text-right">
                            <div className="font-mono tabular-nums font-semibold text-ink">
                              {formatPct(f.currentPercentage)}
                            </div>
                            <div className="mt-1 ml-auto w-16 h-1 bg-subtle rounded-xs overflow-hidden">
                              <div
                                className={`h-full ${
                                  f.status === 'critical'
                                    ? 'bg-crit'
                                    : f.status === 'warning'
                                    ? 'bg-warn'
                                    : f.status === 'safe'
                                    ? 'bg-safe'
                                    : 'bg-rule'
                                }`}
                                style={{
                                  width: `${Math.min(
                                    100,
                                    Math.max(0, f.currentPercentage ?? 0)
                                  )}%`,
                                }}
                              />
                            </div>
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-ink">
                            {f.status === 'critical' ? (
                              <span className="text-crit">
                                {f.classesNeededToRecover !== null
                                  ? `Need +${f.classesNeededToRecover}`
                                  : 'Unrecoverable'}
                              </span>
                            ) : f.status === 'no_data' ? (
                              <span className="text-muted">—</span>
                            ) : (
                              <span>
                                {f.maxAdditionalMissableSemester} sem / {f.safeConsecutiveSkipsNow} now
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <RiskLabel status={f.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Right 4 cols: Soft 3D Accent Rail */}
        <aside className="lg:col-span-4 space-y-5">
          <section className="aw-card-3d p-5 space-y-3">
            <div className="flex items-end justify-between border-b border-rule pb-2.5">
              <h2 className="text-base font-bold text-ink font-display">Alerts</h2>
              <span className="text-xs font-mono tabular-nums font-medium text-warn">
                {notifications.length} active
              </span>
            </div>

            {notifications.length === 0 ? (
              <p className="text-xs text-muted leading-relaxed">
                Every course sits above its required threshold with no active conflicts.
              </p>
            ) : (
              <div className="divide-y divide-rule max-h-[300px] overflow-y-auto">
                {notifications.slice(0, 8).map((n) => (
                  <div key={n.id} className="py-3 first:pt-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <AlertTriangle
                        className={`w-3.5 h-3.5 shrink-0 ${
                          n.severity === 'critical'
                            ? 'text-crit'
                            : n.severity === 'warning'
                            ? 'text-warn'
                            : 'text-accent'
                        }`}
                      />
                      <span className="text-xs font-bold text-ink">{n.title}</span>
                    </div>
                    <p className="text-xs text-muted leading-relaxed">{n.message}</p>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="aw-tile-amber p-5 space-y-3">
            <div className="flex items-end justify-between border-b border-warn/20 pb-2.5">
              <h2 className="text-base font-bold text-ink font-display">
                Upcoming breaks
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('calendar')}
                className="text-xs font-semibold text-warn hover:underline underline-offset-4"
              >
                Edit
              </button>
            </div>
            {upcomingHolidays.length === 0 ? (
              <p className="text-xs text-muted">No upcoming holidays or exams listed.</p>
            ) : (
              <div className="divide-y divide-warn/15">
                {upcomingHolidays.slice(0, 4).map((ev) => (
                  <div
                    key={ev.id}
                    className="py-2.5 first:pt-1 flex items-baseline justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-ink truncate">
                        {ev.title}
                      </div>
                      <div className="text-[11px] text-muted capitalize mt-0.5">
                        {ev.eventType.replace(/_/g, ' ')},{' '}
                        {ev.affectsAttendance ? 'classes excluded' : 'classes active'}
                      </div>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-warn font-semibold shrink-0">
                      {ev.startDate}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="aw-tile-violet p-5 space-y-3">
            <div className="flex items-end justify-between border-b border-stamp/20 pb-2.5">
              <h2 className="text-base font-bold text-ink font-display">
                Focus blocks
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('productivity')}
                className="text-xs font-semibold text-stamp hover:underline underline-offset-4"
              >
                Open planner
              </button>
            </div>
            {upcomingProductivity.length === 0 ? (
              <p className="text-xs text-muted">
                No project or study sessions scheduled yet.
              </p>
            ) : (
              <div className="divide-y divide-stamp/15">
                {upcomingProductivity.slice(0, 4).map((p) => (
                  <div
                    key={p.id}
                    className="py-2.5 first:pt-1 flex items-baseline justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-ink truncate">
                        {p.title}
                      </div>
                      <div className="text-[11px] text-muted capitalize mt-0.5">
                        {p.category}, {p.startTime}–{p.endTime}
                      </div>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-stamp font-semibold shrink-0">
                      {p.date}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
