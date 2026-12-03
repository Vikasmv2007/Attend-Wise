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
  locationPromptSession: CalendarSessionInstance | null;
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
  locationPromptSession,
  onMarkAttendance,
  onNavigate,
  onCheckCampusProximity,
  locationEnabled,
}: Props) {
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const handleMark = async (
    sess: CalendarSessionInstance,
    status: 'attended' | 'missed' | 'cancelled',
    method: 'manual' | 'location_assisted' = 'manual'
  ) => {
    setBusyKey(sess.key);
    try {
      await onMarkAttendance(sess, status, method);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Summary Strip */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <p className="text-xs text-slate-500">
            {collegeName || 'Academic Term'}
            {semester ? ` · ${semester}` : ''}
            {` · ${todayDate}`}
          </p>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight mt-0.5">
            {studentName ? `${studentName}'s Attendance Overview` : 'Attendance Overview'}
          </h1>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {locationEnabled && onCheckCampusProximity && (
            <button
              type="button"
              onClick={onCheckCampusProximity}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <MapPin className="w-3.5 h-3.5 text-blue-600" />
              Check Campus Location
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('absence')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap"
          >
            Simulate Absence
          </button>
        </div>
      </div>

      {/* Location-Assisted Confirmation Banner (when triggered inside campus geofence) */}
      {locationPromptSession && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3">
            <MapPin className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Location-Assisted Attendance Check
              </h3>
              <p className="text-xs text-slate-700 mt-0.5">
                You appear to be within your campus geofence during{' '}
                <span className="font-semibold">{locationPromptSession.subjectName}</span> (
                {locationPromptSession.startTime}–{locationPromptSession.endTime}). Are you attending this class?
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busyKey === locationPromptSession.key}
              onClick={() => handleMark(locationPromptSession, 'attended', 'location_assisted')}
              className="px-3.5 py-2 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg whitespace-nowrap"
            >
              Yes, I&apos;m attending
            </button>
            <button
              type="button"
              disabled={busyKey === locationPromptSession.key}
              onClick={() => handleMark(locationPromptSession, 'missed', 'location_assisted')}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
            >
              No, I&apos;m not attending
            </button>
          </div>
        </div>
      )}

      {/* Primary KPI Grid — Focal Attendance Gauge + 3 Structural Cards */}
      {(() => {
        const pct = overallSummary.overallPercentage ?? 0;
        const radius = 24;
        const circumference = 2 * Math.PI * radius;
        const dashOffset = circumference - (Math.min(100, Math.max(0, pct)) / 100) * circumference;
        const ringColor =
          overallSummary.overallStatus === 'critical'
            ? '#F87171'
            : overallSummary.overallStatus === 'warning'
            ? '#FBBF24'
            : overallSummary.overallStatus === 'safe'
            ? '#34D399'
            : '#60A5FA';
        const statusText =
          overallSummary.overallStatus === 'critical'
            ? 'Critical'
            : overallSummary.overallStatus === 'warning'
            ? 'Near Limit'
            : overallSummary.overallStatus === 'safe'
            ? 'On Track'
            : 'No Data';
        const statusColorClass =
          overallSummary.overallStatus === 'critical'
            ? 'text-red-300'
            : overallSummary.overallStatus === 'warning'
            ? 'text-amber-300'
            : overallSummary.overallStatus === 'safe'
            ? 'text-emerald-300'
            : 'text-slate-300';
        const conductedTotal = overallSummary.totalConducted;
        const attendedRatio =
          conductedTotal > 0 ? Math.min(100, (overallSummary.totalAttended / conductedTotal) * 100) : 0;

        return (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch">
            {/* Focal Visual Anchor */}
            <div className="bg-slate-950 text-white border border-slate-900 rounded-xl p-5 flex items-center justify-between gap-4 shadow-xs">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-300">Overall Attendance</span>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span className={`text-xs font-semibold ${statusColorClass}`}>{statusText}</span>
                </div>
                <div className="mt-2 text-3xl font-bold font-mono tabular-nums tracking-tight">
                  {formatPct(overallSummary.overallPercentage)}
                </div>
                <p className="mt-1.5 text-xs text-slate-400 font-mono tabular-nums">
                  {overallSummary.totalAttended}/{overallSummary.totalConducted} conducted
                  {overallSummary.projectedOverallPercentage !== null
                    ? ` · Proj. ${overallSummary.projectedOverallPercentage.toFixed(1)}%`
                    : ''}
                </p>
              </div>
              <svg width="62" height="62" viewBox="0 0 62 62" className="shrink-0" aria-hidden="true">
                <circle
                  cx="31"
                  cy="31"
                  r={radius}
                  fill="none"
                  stroke="#1E293B"
                  strokeWidth="5.5"
                />
                <circle
                  cx="31"
                  cy="31"
                  r={radius}
                  fill="none"
                  stroke={ringColor}
                  strokeWidth="5.5"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={overallSummary.overallPercentage === null ? circumference : dashOffset}
                  transform="rotate(-90 31 31)"
                  style={{ transition: 'stroke-dashoffset 250ms cubic-bezier(0.16, 1, 0.3, 1)' }}
                />
              </svg>
            </div>

            <div className="bg-white border border-slate-200/90 rounded-xl p-5 flex flex-col justify-between shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div>
                <span className="text-xs font-medium text-slate-500">Classes Attended / Missed</span>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-3xl font-bold font-mono tabular-nums text-slate-950">
                    {overallSummary.totalAttended}
                  </span>
                  <span className="text-sm font-mono tabular-nums text-slate-400">
                    / {overallSummary.totalMissed} missed
                  </span>
                </div>
              </div>
              <div className="mt-3 space-y-1.5">
                <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-700 rounded-full transition-all"
                    style={{ width: `${attendedRatio}%` }}
                  />
                </div>
                <p className="text-xs text-slate-500 font-mono tabular-nums">
                  {overallSummary.totalUpcoming} upcoming scheduled
                </p>
              </div>
            </div>

            <div className="bg-white border border-slate-200/90 rounded-xl p-5 flex flex-col justify-between shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div>
                <span className="text-xs font-medium text-slate-500">Subject Standing</span>
                <div className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-950">
                  {overallSummary.safeCount}/{forecasts.length}
                </div>
              </div>
              <p className="mt-3 text-xs text-slate-600 font-mono tabular-nums">
                <span className="text-emerald-700 font-semibold">{overallSummary.safeCount} safe</span>
                {' · '}
                <span className="text-amber-700 font-semibold">{overallSummary.warningCount} warn</span>
                {' · '}
                <span className="text-red-700 font-semibold">{overallSummary.criticalCount} risk</span>
              </p>
            </div>

            <div className="bg-white border border-slate-200/90 rounded-xl p-5 flex flex-col justify-between shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div>
                <span className="text-xs font-medium text-slate-500">Planned Absences &amp; Holidays</span>
                <div className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-950">
                  {overallSummary.totalPlannedAbsences}
                </div>
              </div>
              <p className="mt-3 text-xs text-slate-500 font-mono tabular-nums">
                {upcomingHolidays.length} upcoming holiday{upcomingHolidays.length === 1 ? '' : 's'}
              </p>
            </div>
          </div>
        );
      })()}

      {/* Main 2-column Workspace Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 cols: Today's Schedule + Subject Breakdown */}
        <div className="lg:col-span-7 space-y-6">
          <div className="bg-white border border-slate-200/90 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Today&apos;s Classes</h2>
                <p className="text-xs text-slate-500">
                  Confirm attendance or mark cancelled sessions ({todayDate})
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('calendar')}
                className="text-xs font-medium text-blue-600 hover:underline whitespace-nowrap"
              >
                Open Calendar
              </button>
            </div>

            {todaySessions.length === 0 ? (
              <div className="p-6 text-center">
                <Calendar className="w-6 h-6 text-slate-300 mx-auto mb-2" />
                <p className="text-sm font-medium text-slate-700">No classes scheduled today</p>
                <p className="text-xs text-slate-500 mt-1">
                  Enjoy your free day or add a personal productivity block in the Planner.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {todaySessions.map((sess) => (
                  <div
                    key={sess.key}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-sm mt-1.5 shrink-0"
                        style={{ backgroundColor: sess.subjectColor }}
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">
                          {sess.subjectName}
                        </div>
                        <div className="text-xs text-slate-500 font-mono tabular-nums flex flex-wrap items-center gap-1.5 mt-0.5">
                          <Clock className="w-3 h-3" />
                          <span>
                            {sess.startTime}–{sess.endTime}
                          </span>
                          {sess.room && <span>· {sess.room}</span>}
                          <span>· {sess.sessionType}</span>
                          {sess.isPlannedAbsent && (
                            <span className="text-amber-700 font-sans font-medium">
                              · Planned absence
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busyKey === sess.key}
                        onClick={() => handleMark(sess, 'attended')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                          sess.status === 'attended'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-emerald-50 hover:text-emerald-700'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5" />
                        Attended
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === sess.key}
                        onClick={() => handleMark(sess, 'missed')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                          sess.status === 'missed'
                            ? 'bg-red-600 text-white border-red-600'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-red-50 hover:text-red-700'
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
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                          sess.status === 'cancelled'
                            ? 'bg-slate-700 text-white border-slate-700'
                            : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-100'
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
          </div>

          {/* Subject-wise Attendance Table */}
          <div className="bg-white border border-slate-200/90 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Subject-Wise Attendance</h2>
                <p className="text-xs text-slate-500">
                  Live standing, remaining safe absences, and recovery targets
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('attendance')}
                className="text-xs font-medium text-blue-600 hover:underline whitespace-nowrap"
              >
                Manage Subjects
              </button>
            </div>

            {forecasts.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No subjects configured yet. Add subjects in the Attendance tab.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-600">
                      <th className="py-2.5 px-4 font-medium">Subject</th>
                      <th className="py-2.5 px-3 font-medium text-right">Att / Cond</th>
                      <th className="py-2.5 px-3 font-medium text-right">Current %</th>
                      <th className="py-2.5 px-3 font-medium text-right">Safe Margin</th>
                      <th className="py-2.5 px-4 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {forecasts.map((f) => (
                      <tr key={f.subject.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <span
                              className="w-2 h-2 rounded-xs shrink-0"
                              style={{ backgroundColor: f.subject.color }}
                            />
                            <div>
                              <div className="font-semibold text-slate-900">{f.subject.name}</div>
                              <div className="text-[11px] text-slate-500">
                                {f.subject.code || 'Course'} · Min {f.requiredPercentage}%
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                          {f.attended}/{f.conducted}
                        </td>
                        <td className="py-3 px-3 text-right">
                          <div className="font-mono tabular-nums font-semibold text-slate-900">
                            {formatPct(f.currentPercentage)}
                          </div>
                          <div className="mt-1 ml-auto w-16 h-1 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                f.status === 'critical'
                                  ? 'bg-red-500'
                                  : f.status === 'warning'
                                  ? 'bg-amber-500'
                                  : f.status === 'safe'
                                  ? 'bg-emerald-500'
                                  : 'bg-slate-300'
                              }`}
                              style={{
                                width: `${Math.min(100, Math.max(0, f.currentPercentage ?? 0))}%`,
                              }}
                            />
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                          {f.status === 'critical' ? (
                            <span className="text-red-700">
                              {f.classesNeededToRecover !== null
                                ? `Need +${f.classesNeededToRecover}`
                                : 'Recovery N/A'}
                            </span>
                          ) : f.status === 'no_data' ? (
                            '—'
                          ) : (
                            <span>{f.maxAdditionalMissableSemester} sem / {f.safeConsecutiveSkipsNow} now</span>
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
            )}
          </div>
        </div>

        {/* Right 5 cols: Alerts, Upcoming Holidays, Productivity */}
        <div className="lg:col-span-5 space-y-6">
          <div className="bg-white border border-slate-200/90 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Smart Alerts &amp; Risks</h2>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {notifications.length} active
              </span>
            </div>

            {notifications.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">
                All subjects are currently within safe institutional attendance limits and no urgent conflicts are active.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[340px] overflow-y-auto">
                {notifications.slice(0, 8).map((n) => (
                  <div key={n.id} className="px-5 py-3.5 space-y-1">
                    <div className="flex items-center gap-2">
                      <AlertTriangle
                        className={`w-3.5 h-3.5 shrink-0 ${
                          n.severity === 'critical'
                            ? 'text-red-600'
                            : n.severity === 'warning'
                            ? 'text-amber-600'
                            : 'text-blue-600'
                        }`}
                      />
                      <span className="text-xs font-semibold text-slate-900">{n.title}</span>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{n.message}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200/90 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Upcoming Holidays &amp; Exams</h2>
              <button
                type="button"
                onClick={() => onNavigate('calendar')}
                className="text-xs font-medium text-blue-600 hover:underline"
              >
                Edit
              </button>
            </div>
            {upcomingHolidays.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">
                No upcoming academic events or holidays added.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {upcomingHolidays.slice(0, 4).map((ev) => (
                  <div key={ev.id} className="px-5 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 truncate">{ev.title}</div>
                      <div className="text-[11px] text-slate-500 capitalize">
                        {ev.eventType.replace(/_/g, ' ')} ·{' '}
                        {ev.affectsAttendance ? 'Excluded from classes' : 'Classes active'}
                      </div>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-slate-600 shrink-0">
                      {ev.startDate}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200/90 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Productivity Schedule</h2>
              <button
                type="button"
                onClick={() => onNavigate('productivity')}
                className="text-xs font-medium text-blue-600 hover:underline"
              >
                Open Planner
              </button>
            </div>
            {upcomingProductivity.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">
                No upcoming coding, project, or hackathon sessions scheduled yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {upcomingProductivity.slice(0, 4).map((p) => (
                  <div key={p.id} className="px-5 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 truncate">{p.title}</div>
                      <div className="text-[11px] text-slate-500 capitalize">
                        {p.category} · {p.startTime}–{p.endTime}
                      </div>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-slate-600 shrink-0">
                      {p.date}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
