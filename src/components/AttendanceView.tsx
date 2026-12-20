import React, { useMemo, useState } from 'react';
import { Check, Edit2, Plus, Search, Trash2, X } from 'lucide-react';
import {
  AttendanceRecord,
  Subject,
  SubjectForecast,
  TimetableSlot,
} from '../types/attendwise.ts';
import { inferSubjectCredits, isOneCreditSubject } from '../lib/attendanceEngine.ts';
import { formatPct, RiskLabel } from './StatusText.tsx';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const PALETTE = ['#0E29DE', '#FCA709', '#10B981', '#F43F5E', '#8B5CF6', '#855E3D'];

type SubjectFilter = 'all' | 'below_75' | 'one_credit' | 'labs';

interface Props {
  defaultMinAttendance: number;
  forecasts: SubjectForecast[];
  timetableSlots: TimetableSlot[];
  attendanceRecords: AttendanceRecord[];
  todayDate: string;
  onCreateSubject: (payload: Omit<Subject, 'id' | 'userId'>) => Promise<void>;
  onUpdateSubject: (id: number, payload: Partial<Subject>) => Promise<void>;
  onDeleteSubject: (id: number) => Promise<void>;
  onAddSlot: (payload: Omit<TimetableSlot, 'id' | 'userId'>) => Promise<void>;
  onDeleteSlot: (id: number) => Promise<void>;
  onLogAttendance: (payload: {
    subjectId: number;
    date: string;
    startTime: string;
    endTime: string;
    status: 'attended' | 'missed' | 'cancelled';
    notes: string;
  }) => Promise<void>;
  onDeleteRecord: (id: number) => Promise<void>;
}

function isSubjectLab(sub: Subject, slots: TimetableSlot[]): boolean {
  const combined = `${sub.name} ${sub.code}`.toLowerCase();
  if (/\b(lab|laboratory|practical|workshop)\b/.test(combined)) return true;
  return slots.some((sl) => sl.subjectId === sub.id && sl.sessionType === 'lab');
}

export function AttendanceView({
  defaultMinAttendance,
  forecasts,
  timetableSlots,
  attendanceRecords,
  todayDate,
  onCreateSubject,
  onUpdateSubject,
  onDeleteSubject,
  onAddSlot,
  onDeleteSlot,
  onLogAttendance,
  onDeleteRecord,
}: Props) {
  const [editingSubject, setEditingSubject] = useState<Subject | null>(null);
  const [showAddSubject, setShowAddSubject] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [quickBusyId, setQuickBusyId] = useState<number | null>(null);

  // Filter & Search state
  const [filterTab, setFilterTab] = useState<SubjectFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Subject form state
  const [sName, setSName] = useState('');
  const [sCode, setSCode] = useState('');
  const [sInstructor, setSInstructor] = useState('');
  const [sCredits, setSCredits] = useState<number>(3);
  const [creditsManuallyEdited, setCreditsManuallyEdited] = useState(false);
  const [sColor, setSColor] = useState(PALETTE[0]);
  const [sMin, setSMin] = useState('');
  const [sConducted, setSConducted] = useState(0);
  const [sAttended, setSAttended] = useState(0);

  // Quick log session form
  const [logSubjId, setLogSubjId] = useState<number>(forecasts[0]?.subject.id || 0);
  const [logDate, setLogDate] = useState(todayDate);
  const [logStatus, setLogStatus] = useState<'attended' | 'missed' | 'cancelled'>('attended');
  const [logNotes, setLogNotes] = useState('');

  // Quick timetable slot form
  const [slotSubjId, setSlotSubjId] = useState<number>(forecasts[0]?.subject.id || 0);
  const [slotDay, setSlotDay] = useState<number>(1);
  const [slotStart, setSlotStart] = useState('09:00');
  const [slotEnd, setSlotEnd] = useState('10:00');
  const [slotRoom, setSlotRoom] = useState('');
  const [slotType, setSlotType] = useState<'lecture' | 'lab' | 'tutorial'>('lecture');

  const effectiveLogSubjId = forecasts.some((f) => f.subject.id === logSubjId)
    ? logSubjId
    : forecasts[0]?.subject.id || 0;
  const effectiveSlotSubjId = forecasts.some((f) => f.subject.id === slotSubjId)
    ? slotSubjId
    : forecasts[0]?.subject.id || 0;

  const summaryStats = useMemo(() => {
    const total = forecasts.length;
    const safe = forecasts.filter((f) => f.status === 'safe').length;
    const below75 = forecasts.filter(
      (f) => f.currentPercentage !== null && f.currentPercentage < 75
    ).length;
    const protectedCourses = forecasts.filter(
      (f) => isOneCreditSubject(f.subject) || isSubjectLab(f.subject, timetableSlots)
    ).length;
    return { total, safe, below75, protectedCourses };
  }, [forecasts, timetableSlots]);

  const filteredForecasts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return forecasts.filter((f) => {
      if (q) {
        const hay = `${f.subject.name} ${f.subject.code} ${f.subject.instructor}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filterTab === 'below_75') {
        return f.currentPercentage !== null && f.currentPercentage < 75;
      }
      if (filterTab === 'one_credit') {
        return isOneCreditSubject(f.subject);
      }
      if (filterTab === 'labs') {
        return isSubjectLab(f.subject, timetableSlots);
      }
      return true;
    });
  }, [forecasts, timetableSlots, filterTab, searchQuery]);

  const openAddSubject = () => {
    setErrorMsg(null);
    setModalError(null);
    setEditingSubject(null);
    setSName('');
    setSCode('');
    setSInstructor('');
    setSCredits(3);
    setCreditsManuallyEdited(false);
    setSColor(PALETTE[forecasts.length % PALETTE.length]);
    setSMin('');
    setSConducted(0);
    setSAttended(0);
    setShowAddSubject(true);
  };

  const openEditSubject = (sub: Subject) => {
    setErrorMsg(null);
    setModalError(null);
    setEditingSubject(sub);
    setSName(sub.name);
    setSCode(sub.code);
    setSInstructor(sub.instructor);
    setSCredits(sub.credits ?? inferSubjectCredits(sub.name, sub.code));
    setCreditsManuallyEdited(true);
    setSColor(sub.color);
    setSMin(
      sub.minAttendance !== null && sub.minAttendance !== undefined
        ? String(sub.minAttendance)
        : ''
    );
    setSConducted(sub.conductedOffset);
    setSAttended(sub.attendedOffset);
    setShowAddSubject(true);
  };

  const handleSaveSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sName.trim()) {
      setModalError('Subject name is required.');
      return;
    }
    setModalError(null);
    setErrorMsg(null);
    setBusy(true);
    try {
      const conductedOffset = Number.isFinite(sConducted)
        ? Math.max(0, Math.floor(sConducted))
        : 0;
      const attendedOffset = Number.isFinite(sAttended)
        ? Math.min(conductedOffset, Math.max(0, Math.floor(sAttended)))
        : 0;
      const trimmedMin = sMin.trim();
      const parsedMin = Number(trimmedMin);
      const payload = {
        name: sName.trim(),
        code: sCode.trim(),
        instructor: sInstructor.trim(),
        color: sColor,
        credits: Math.min(10, Math.max(1, Math.round(sCredits || 3))),
        minAttendance:
          trimmedMin === '' || !Number.isFinite(parsedMin)
            ? null
            : Math.min(100, Math.max(0, parsedMin)),
        conductedOffset,
        attendedOffset,
      };
      if (editingSubject) {
        await onUpdateSubject(editingSubject.id, payload);
      } else {
        await onCreateSubject(payload);
      }
      setShowAddSubject(false);
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to save subject.');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickCardMark = async (
    subjectId: number,
    status: 'attended' | 'missed'
  ) => {
    setErrorMsg(null);
    setQuickBusyId(subjectId);
    try {
      await onLogAttendance({
        subjectId,
        date: todayDate,
        startTime: new Date().toTimeString().slice(0, 5),
        endTime: '23:59',
        status,
        notes: 'Quick tracker log',
      });
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to log class status.');
    } finally {
      setQuickBusyId(null);
    }
  };

  const handleQuickLog = async (e: React.FormEvent) => {
    e.preventDefault();
    const sid = effectiveLogSubjId;
    if (!sid) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(logDate)) {
      setErrorMsg('Please select a valid date.');
      return;
    }
    setErrorMsg(null);
    setBusy(true);
    try {
      await onLogAttendance({
        subjectId: sid,
        date: logDate,
        startTime: '09:00',
        endTime: '10:00',
        status: logStatus,
        notes: logNotes.trim(),
      });
      setLogNotes('');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to log attendance entry.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    const sid = effectiveSlotSubjId;
    if (!sid) return;
    if (slotEnd <= slotStart) {
      setErrorMsg('Timetable slot end time must be after start time.');
      return;
    }
    setErrorMsg(null);
    setBusy(true);
    try {
      await onAddSlot({
        subjectId: sid,
        dayOfWeek: slotDay,
        startTime: slotStart,
        endTime: slotEnd,
        room: slotRoom.trim(),
        sessionType: slotType,
      });
      setSlotRoom('');
      setSlotType('lecture');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to add timetable slot.');
    } finally {
      setBusy(false);
    }
  };

  const runDelete = async (action: () => Promise<void>, fallbackMsg: string) => {
    setErrorMsg(null);
    setBusy(true);
    try {
      await action();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : fallbackMsg);
    } finally {
      setBusy(false);
    }
  };

  const subjectMap = new Map(forecasts.map((f) => [f.subject.id, f.subject]));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold font-display text-ink tracking-tight">
            Subject-Wise Attendance Tracker
          </h1>
          <p className="text-xs text-muted mt-0.5">
            Track course weights, 1-credit &amp; lab protection, safe skips, and instant session logging.
          </p>
        </div>
        <button
          type="button"
          onClick={openAddSubject}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium aw-btn-3d whitespace-nowrap shrink-0 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Subject
        </button>
      </div>

      {errorMsg && (
        <div className="p-3 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-crit/80 hover:text-crit"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* KPI Summary Bar & Filters */}
      {forecasts.length > 0 && (
        <div className="aw-card-3d p-4 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-3 border-b border-rule">
            <div>
              <div className="text-[11px] text-muted">Total Subjects</div>
              <div className="text-lg font-bold font-mono tabular-nums text-ink">
                {summaryStats.total}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted">Safe (≥ Target)</div>
              <div className="text-lg font-bold font-mono tabular-nums text-safe">
                {summaryStats.safe}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted">Below 75% Risk</div>
              <div className="text-lg font-bold font-mono tabular-nums text-crit">
                {summaryStats.below75}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted">1-Credit / Lab Guarded</div>
              <div className="text-lg font-bold font-mono tabular-nums text-warn">
                {summaryStats.protectedCourses}
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-subtle border border-rule rounded-md w-fit">
              {(
                [
                  { id: 'all', label: 'All Courses' },
                  { id: 'below_75', label: 'Below 75%' },
                  { id: 'one_credit', label: '1-Credit' },
                  { id: 'labs', label: 'Labs' },
                ] as Array<{ id: SubjectFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterTab(tab.id)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    filterTab === tab.id
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by course, code, faculty…"
                className="w-full pl-8 pr-3 py-1.5 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
              />
            </div>
          </div>
        </div>
      )}

      {/* Subject Cards Grid (2-column generous layout — no mid-word truncation) */}
      {forecasts.length === 0 ? (
        <div className="aw-card-3d p-10 text-center">
          <p className="text-sm font-medium text-ink">No subjects added yet</p>
          <p className="text-xs text-muted mt-1 mb-4">
            Add your first college subject to start tracking attendance and projections.
          </p>
          <button
            type="button"
            onClick={openAddSubject}
            className="px-4 py-2 text-xs font-medium aw-btn-3d transition-colors"
          >
            Add First Subject
          </button>
        </div>
      ) : filteredForecasts.length === 0 ? (
        <div className="aw-card-3d p-8 text-center text-xs text-muted">
          No courses match your current filter.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredForecasts.map((f) => {
            const pct = f.currentPercentage ?? 0;
            const credits = f.subject.credits ?? 3;
            const isOneCr = credits === 1;
            const isLab = isSubjectLab(f.subject, timetableSlots);
            const cardBusy = busy || quickBusyId === f.subject.id;
            const barColor =
              f.status === 'critical'
                ? 'bg-crit'
                : f.status === 'warning'
                ? 'bg-warn'
                : f.status === 'safe'
                ? 'bg-safe'
                : 'bg-rule';
            return (
              <div
                key={f.subject.id}
                className="aw-card-3d p-5 flex flex-col justify-between space-y-4 hover:border-ink/25 transition-colors"
              >
                <div className="space-y-3.5">
                  {/* Card Header: Full wrapping title + inline metadata */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-start gap-2.5">
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0 mt-1.5"
                          style={{ backgroundColor: f.subject.color }}
                        />
                        <h3 className="text-[15px] font-semibold text-ink leading-snug line-clamp-2">
                          {f.subject.name}
                        </h3>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted pl-5">
                        <span className="font-mono whitespace-nowrap">
                          {f.subject.code || 'No code'}
                        </span>
                        <span>·</span>
                        <span
                          className={`whitespace-nowrap ${
                            isOneCr ? 'text-warn font-semibold' : ''
                          }`}
                        >
                          {credits} cr{isOneCr ? ' (Strict)' : ''}
                        </span>
                        {isLab && (
                          <>
                            <span>·</span>
                            <span className="text-accent font-semibold whitespace-nowrap">
                              Lab
                            </span>
                          </>
                        )}
                        {f.subject.instructor && (
                          <>
                            <span>·</span>
                            <span className="truncate max-w-[18ch]">
                              {f.subject.instructor}
                            </span>
                          </>
                        )}
                        <span>·</span>
                        <span className="font-mono whitespace-nowrap">
                          Req {f.requiredPercentage}%
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEditSubject(f.subject)}
                        aria-label={`Edit ${f.subject.name}`}
                        className="p-1.5 text-muted hover:text-ink rounded"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={cardBusy}
                        onClick={() =>
                          runDelete(() => onDeleteSubject(f.subject.id), 'Failed to delete subject.')
                        }
                        aria-label={`Delete ${f.subject.name}`}
                        className="p-1.5 text-muted hover:text-crit rounded disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Percentage + Status + Bar */}
                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between">
                      <div className="text-2xl font-bold font-mono tabular-nums text-ink">
                        {formatPct(f.currentPercentage)}
                      </div>
                      <RiskLabel status={f.status} />
                    </div>

                    <div className="relative h-2 bg-subtle rounded-full overflow-hidden">
                      <div
                        className={`h-full ${barColor} transition-all`}
                        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                      />
                      <div
                        className="absolute top-0 bottom-0 w-0.5 bg-ink/70"
                        style={{ left: `${Math.min(99.5, f.requiredPercentage)}%` }}
                        title={`Minimum required: ${f.requiredPercentage}%`}
                      />
                    </div>
                  </div>

                  {/* 4-Column Stat Grid + Direct Quick-Log Actions */}
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
                    <div className="grid grid-cols-4 gap-3 text-xs flex-1">
                      <div>
                        <div className="text-muted text-[11px]">Conducted</div>
                        <div className="font-mono tabular-nums font-semibold text-ink">
                          {f.conducted}
                        </div>
                      </div>
                      <div>
                        <div className="text-muted text-[11px]">Attended</div>
                        <div className="font-mono tabular-nums font-semibold text-safe">
                          {f.attended}
                        </div>
                      </div>
                      <div>
                        <div className="text-muted text-[11px]">Missed</div>
                        <div className="font-mono tabular-nums font-semibold text-crit">
                          {f.missed}
                        </div>
                      </div>
                      <div>
                        <div className="text-muted text-[11px]">Upcoming</div>
                        <div className="font-mono tabular-nums font-semibold text-ink">
                          {f.upcomingClassesCount}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={cardBusy}
                        onClick={() => handleQuickCardMark(f.subject.id, 'attended')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium bg-safe-soft text-safe border border-safe/30 rounded hover:bg-safe/20 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Check className="w-3 h-3" />
                        + Attended
                      </button>
                      <button
                        type="button"
                        disabled={cardBusy}
                        onClick={() => handleQuickCardMark(f.subject.id, 'missed')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium bg-crit-soft text-crit border border-crit/30 rounded hover:bg-crit/20 disabled:opacity-50 whitespace-nowrap"
                      >
                        <X className="w-3 h-3" />
                        + Missed
                      </button>
                    </div>
                  </div>
                </div>

                {/* Uniform Bottom Footer */}
                <div className="mt-auto pt-3 border-t border-rule text-xs space-y-1">
                  {f.status === 'critical' ? (
                    <p className="text-crit font-medium">
                      {f.classesNeededToRecover !== null
                        ? `Attend ${f.classesNeededToRecover} consecutive class${
                            f.classesNeededToRecover === 1 ? '' : 'es'
                          } to recover ${f.requiredPercentage}%.`
                        : `Mathematically unable to reach ${f.requiredPercentage}%.`}
                    </p>
                  ) : f.status === 'no_data' ? (
                    <p className="text-muted">
                      {f.upcomingClassesCount} upcoming classes scheduled this semester.
                    </p>
                  ) : (
                    <p className="text-ink">
                      Can miss <span className="font-mono font-semibold text-ink">{f.maxAdditionalMissableSemester}</span>{' '}
                      more across semester ({f.safeConsecutiveSkipsNow} consecutive right now).
                    </p>
                  )}
                  <p className="text-muted font-mono tabular-nums">
                    Upcoming: {f.upcomingClassesCount} · Proj. End: {formatPct(f.projectedPercentage)}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Quick Session Logger + Weekly Timetable Editor */}
      {forecasts.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form
            onSubmit={handleQuickLog}
            className="aw-card-3d p-5 space-y-4"
          >
            <div>
              <h2 className="text-base font-semibold text-ink">
                Log Manual Attendance Entry
              </h2>
              <p className="text-xs text-muted">
                Record an individual class session or correction. Updates all projections immediately.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  Subject
                </label>
                <select
                  value={effectiveLogSubjId}
                  onChange={(e) => setLogSubjId(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                >
                  {forecasts.map((f) => (
                    <option key={f.subject.id} value={f.subject.id}>
                      {f.subject.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  Date
                </label>
                <input
                  type="date"
                  value={logDate}
                  onChange={(e) => setLogDate(e.target.value)}
                  className="w-full px-3 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  Status
                </label>
                <select
                  value={logStatus}
                  onChange={(e) =>
                    setLogStatus(e.target.value as 'attended' | 'missed' | 'cancelled')
                  }
                  className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                >
                  <option value="attended">Attended</option>
                  <option value="missed">Missed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  Notes
                </label>
                <input
                  type="text"
                  value={logNotes}
                  onChange={(e) => setLogNotes(e.target.value)}
                  placeholder="Optional note"
                  className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-medium aw-btn-3d disabled:opacity-50 transition-colors"
            >
              Record Entry
            </button>
          </form>

          <div className="aw-card-3d p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-ink">
                Weekly Timetable Slots
              </h2>
              <p className="text-xs text-muted">
                Add or remove recurring weekly slots used to forecast upcoming classes.
              </p>
            </div>
            <form onSubmit={handleAddSlot} className="grid grid-cols-2 sm:grid-cols-6 gap-2 items-end">
              <div className="col-span-2">
                <label className="block text-[11px] text-muted mb-1">
                  Subject
                </label>
                <select
                  value={effectiveSlotSubjId}
                  onChange={(e) => setSlotSubjId(Number(e.target.value))}
                  className="w-full px-2 py-1.5 border border-rule rounded text-xs bg-surface text-ink"
                >
                  {forecasts.map((f) => (
                    <option key={f.subject.id} value={f.subject.id}>
                      {f.subject.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">
                  Day
                </label>
                <select
                  value={slotDay}
                  onChange={(e) => setSlotDay(Number(e.target.value))}
                  className="w-full px-2 py-1.5 border border-rule rounded text-xs bg-surface text-ink"
                >
                  {DAY_NAMES.map((dn, idx) => (
                    <option key={dn} value={idx}>
                      {dn}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">
                  Start
                </label>
                <input
                  type="time"
                  value={slotStart}
                  onChange={(e) => setSlotStart(e.target.value)}
                  className="w-full px-2 py-1.5 border border-rule rounded text-xs font-mono bg-surface text-ink"
                />
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">
                  End
                </label>
                <input
                  type="time"
                  value={slotEnd}
                  onChange={(e) => setSlotEnd(e.target.value)}
                  className="w-full px-2 py-1.5 border border-rule rounded text-xs font-mono bg-surface text-ink"
                />
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">
                  Type
                </label>
                <select
                  value={slotType}
                  onChange={(e) => setSlotType(e.target.value as 'lecture' | 'lab' | 'tutorial')}
                  className="w-full px-2 py-1.5 border border-rule rounded text-xs bg-surface text-ink"
                >
                  <option value="lecture">Lecture</option>
                  <option value="lab">Lab</option>
                  <option value="tutorial">Tutorial</option>
                </select>
              </div>
              <div className="col-span-2 sm:col-span-4">
                <label className="block text-[11px] text-muted mb-1">
                  Room (Optional)
                </label>
                <input
                  type="text"
                  value={slotRoom}
                  onChange={(e) => setSlotRoom(e.target.value)}
                  placeholder="e.g. CS Lab 2 / Room 304"
                  className="w-full px-2 py-1.5 border border-rule rounded text-xs bg-surface text-ink placeholder:text-muted/70"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="col-span-2 px-3 py-1.5 text-xs font-medium text-accent-ink bg-accent hover:bg-accent-hover rounded disabled:opacity-50 transition-colors"
              >
                Add Slot
              </button>
            </form>

            <div className="max-h-40 overflow-y-auto divide-y divide-rule border border-rule rounded-md">
              {timetableSlots.length === 0 ? (
                <p className="p-3 text-xs text-muted">No weekly slots defined.</p>
              ) : (
                timetableSlots.map((sl) => (
                  <div
                    key={sl.id}
                    className="px-3 py-2 flex items-center justify-between text-xs hover:bg-subtle/60"
                  >
                    <div className="truncate">
                      <span className="font-medium text-ink">
                        {subjectMap.get(sl.subjectId)?.name || 'Subject'}
                      </span>{' '}
                      <span className="text-muted font-mono tabular-nums">
                        · {DAY_NAMES[sl.dayOfWeek]} {sl.startTime}–{sl.endTime}
                        {sl.sessionType === 'lab'
                          ? ' · Lab'
                          : sl.sessionType === 'tutorial'
                          ? ' · Tut'
                          : ''}
                        {sl.room ? ` · ${sl.room}` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => runDelete(() => onDeleteSlot(sl.id), 'Failed to delete timetable slot.')}
                      className="text-muted hover:text-crit p-1 disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Attendance History */}
      <div className="aw-card-3d overflow-hidden">
        <div className="px-5 py-4 border-b border-rule flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Recorded Attendance History
            </h2>
            <p className="text-xs text-muted">
              Individual class logs recorded via calendar, location check-in, or manual entry
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-muted">
            {attendanceRecords.length} entries
          </span>
        </div>
        {attendanceRecords.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted">
            No individual session logs recorded yet. Baseline subject counts are editable on each subject card above.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-72 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-rule bg-subtle/80 text-muted">
                  <th className="py-2.5 px-4 font-medium">Date</th>
                  <th className="py-2.5 px-3 font-medium">Subject</th>
                  <th className="py-2.5 px-3 font-medium">Time</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium">Method</th>
                  <th className="py-2.5 px-4 font-medium text-right">Delete</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {attendanceRecords.slice(0, 50).map((r) => (
                  <tr key={r.id} className="hover:bg-subtle/60">
                    <td className="py-2.5 px-4 font-mono tabular-nums text-ink">
                      {r.date}
                    </td>
                    <td className="py-2.5 px-3 font-medium text-ink">
                      {subjectMap.get(r.subjectId)?.name || 'Subject'}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-muted">
                      {r.startTime}–{r.endTime}
                    </td>
                    <td className="py-2.5 px-3 capitalize font-medium text-ink">
                      {r.status}
                    </td>
                    <td className="py-2.5 px-3 text-muted capitalize">
                      {r.verificationMethod.replace(/_/g, ' ')}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => runDelete(() => onDeleteRecord(r.id), 'Failed to delete attendance entry.')}
                        className="p-1 text-muted hover:text-crit disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add/Edit Subject Modal */}
      {showAddSubject && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveSubject}
            className="aw-card-3d w-full max-w-md p-6 space-y-4 shadow-lg"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-ink">
                {editingSubject ? `Edit ${editingSubject.name}` : 'Add Subject'}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddSubject(false)}
                className="p-1 text-muted hover:text-ink"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {modalError && (
              <div className="p-2.5 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md">
                {modalError}
              </div>
            )}
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  Subject Name
                </label>
                <input
                  type="text"
                  required
                  value={sName}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSName(next);
                    if (!creditsManuallyEdited && !editingSubject) {
                      setSCredits(inferSubjectCredits(next, sCode));
                    }
                  }}
                  placeholder="e.g. Operating Systems"
                  className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">
                    Course Code
                  </label>
                  <input
                    type="text"
                    value={sCode}
                    onChange={(e) => setSCode(e.target.value)}
                    placeholder="CS303"
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">
                    Credits
                  </label>
                  <select
                    value={sCredits}
                    onChange={(e) => {
                      setCreditsManuallyEdited(true);
                      setSCredits(Number(e.target.value));
                    }}
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                  >
                    <option value={1}>1 Cr (No-Skip Protected)</option>
                    <option value={2}>2 Credits</option>
                    <option value={3}>3 Credits</option>
                    <option value={4}>4 Credits</option>
                    <option value={5}>5 Credits</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  Instructor
                </label>
                <input
                  type="text"
                  value={sInstructor}
                  onChange={(e) => setSInstructor(e.target.value)}
                  placeholder="Dr. Patel"
                  className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">
                    Baseline Conducted
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={sConducted}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      const nextConducted = Number.isFinite(val) ? Math.max(0, Math.floor(val)) : 0;
                      setSConducted(nextConducted);
                      setSAttended((prev) => Math.min(nextConducted, prev));
                    }}
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">
                    Baseline Attended
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={sConducted}
                    value={sAttended}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      const nextAttended = Number.isFinite(val)
                        ? Math.min(sConducted, Math.max(0, Math.floor(val)))
                        : 0;
                      setSAttended(nextAttended);
                    }}
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 items-center">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">
                    Custom Min % (Blank = {defaultMinAttendance}%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    value={sMin}
                    onChange={(e) => setSMin(e.target.value)}
                    placeholder={`${defaultMinAttendance}`}
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink placeholder:text-muted/70"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">
                    Color
                  </label>
                  <input
                    type="color"
                    value={sColor}
                    onChange={(e) => setSColor(e.target.value)}
                    className="w-full h-9 rounded border border-rule cursor-pointer bg-surface"
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddSubject(false)}
                className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-medium aw-btn-3d disabled:opacity-50 transition-colors"
              >
                {busy ? 'Saving...' : 'Save Subject'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
