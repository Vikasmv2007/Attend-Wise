import React, { useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Trash2,
  Check,
  X,
  Slash,
  CalendarDays,
  Upload,
} from 'lucide-react';
import { CalendarImporter, DraftCalendarRow } from './CalendarImporter.tsx';
import {
  AcademicEvent,
  AcademicEventType,
  AttendanceRecord,
  CalendarSessionInstance,
  PlannedAbsence,
  ProductivityEvent,
  Subject,
  TimetableSlot,
} from '../types/attendwise.ts';
import { GoogleCalendarEventItem } from '../lib/googleCalendar.ts';
import {
  addDays,
  eachDateInRange,
  formatISODate,
  getDayOfWeek,
  getEffectiveSessionsForDate,
  parseISODate,
  resolveDayScheduleContext,
} from '../lib/attendanceEngine.ts';

type ViewMode = 'month' | 'week' | 'day';

interface Props {
  todayDate: string;
  subjects: Subject[];
  timetableSlots: TimetableSlot[];
  academicEvents: AcademicEvent[];
  attendanceRecords: AttendanceRecord[];
  plannedAbsences: PlannedAbsence[];
  productivityEvents: ProductivityEvent[];
  googleCalendarEvents?: GoogleCalendarEventItem[];
  calendarConnected?: boolean;
  syncingCalendar?: boolean;
  onConnectGoogleCalendar?: () => Promise<void>;
  onSyncGoogleCalendar?: () => Promise<void>;
  workingDays: number[];
  semesterStartDate: string;
  semesterEndDate: string;
  onMarkAttendance: (
    session: CalendarSessionInstance,
    status: 'attended' | 'missed' | 'cancelled'
  ) => Promise<void>;
  onAddExtraClass: (payload: {
    subjectId: number;
    date: string;
    startTime: string;
    endTime: string;
    status: 'attended' | 'missed' | 'upcoming';
    notes: string;
  }) => Promise<void>;
  onCreateAcademicEvent: (payload: Omit<AcademicEvent, 'id' | 'userId'>) => Promise<void>;
  onImportAcademicEvents?: (events: Array<Omit<AcademicEvent, 'id' | 'userId'>>) => Promise<void>;
  onDeleteAcademicEvent: (id: number) => Promise<void>;
  onCreateProductivity: (payload: Omit<ProductivityEvent, 'id' | 'userId'>) => Promise<void>;
  onDeleteProductivity: (id: number) => Promise<void>;
}

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function getStatusClasses(status: CalendarSessionInstance['status']): string {
  switch (status) {
    case 'attended':
      return 'bg-safe-soft border-safe/35 text-safe';
    case 'missed':
      return 'bg-crit-soft border-crit/35 text-crit';
    case 'planned_absence':
      return 'bg-warn-soft border-warn/35 text-warn';
    case 'cancelled':
      return 'bg-subtle/70 border-rule text-muted line-through';
    default:
      return 'bg-accent-soft border-accent/35 text-ink';
  }
}

function getStatusLabel(status: CalendarSessionInstance['status']): string {
  switch (status) {
    case 'attended':
      return 'Attended';
    case 'missed':
      return 'Missed';
    case 'planned_absence':
      return 'Planned Absence';
    case 'cancelled':
      return 'Cancelled';
    default:
      return 'Upcoming';
  }
}

export function CalendarView({
  todayDate,
  subjects,
  timetableSlots,
  academicEvents,
  attendanceRecords,
  plannedAbsences,
  productivityEvents,
  googleCalendarEvents = [],
  calendarConnected = false,
  syncingCalendar = false,
  onConnectGoogleCalendar,
  onSyncGoogleCalendar,
  workingDays,
  semesterStartDate,
  semesterEndDate,
  onMarkAttendance,
  onAddExtraClass,
  onCreateAcademicEvent,
  onImportAcademicEvents,
  onDeleteAcademicEvent,
  onCreateProductivity,
  onDeleteProductivity,
}: Props) {
  const [viewMode, setViewMode] = useState<ViewMode>('month');
  const [selectedDate, setSelectedDate] = useState<string>(todayDate);
  const [cursorDate, setCursorDate] = useState<string>(todayDate);
  const [modalMode, setModalMode] = useState<
    'none' | 'academic' | 'extra_class' | 'productivity' | 'import_calendar'
  >('none');
  const [importDraftRows, setImportDraftRows] = useState<DraftCalendarRow[]>([]);
  const [importingEvents, setImportingEvents] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [modalBusy, setModalBusy] = useState(false);

  // Academic Event modal state
  const [evTitle, setEvTitle] = useState('');
  const [evType, setEvType] = useState<AcademicEventType>('college_holiday');
  const [evStart, setEvStart] = useState(selectedDate);
  const [evEnd, setEvEnd] = useState(selectedDate);
  const [evAffects, setEvAffects] = useState(true);
  const [evSubDay, setEvSubDay] = useState<string>('');
  const [evDesc, setEvDesc] = useState('');

  // Extra class modal state
  const [exSubjectId, setExSubjectId] = useState<number>(subjects[0]?.id || 0);
  const [exStart, setExStart] = useState('15:00');
  const [exEnd, setExEnd] = useState('16:00');
  const [exStatus, setExStatus] = useState<'upcoming' | 'attended' | 'missed'>('upcoming');
  const [exNotes, setExNotes] = useState('');

  // Productivity modal state
  const [prTitle, setPrTitle] = useState('');
  const [prCat, setPrCat] = useState('coding');
  const [prStart, setPrStart] = useState('17:00');
  const [prEnd, setPrEnd] = useState('18:30');

  const engineSlice = useMemo(
    () => ({
      subjects,
      timetableSlots,
      academicEvents,
      attendanceRecords,
      plannedAbsences,
      workingDays,
      semesterStartDate,
      semesterEndDate,
      referenceDate: todayDate,
    }),
    [
      subjects,
      timetableSlots,
      academicEvents,
      attendanceRecords,
      plannedAbsences,
      workingDays,
      semesterStartDate,
      semesterEndDate,
      todayDate,
    ]
  );

  const monthGridDates = useMemo(() => {
    const dt = parseISODate(cursorDate);
    const year = dt.getUTCFullYear();
    const month = dt.getUTCMonth();
    const firstOfMonth = `${year}-${String(month + 1).padStart(2, '0')}-01`;
    const firstDow = getDayOfWeek(firstOfMonth);
    const gridStart = addDays(firstOfMonth, -firstDow);
    return Array.from({ length: 42 }, (_, idx) => addDays(gridStart, idx));
  }, [cursorDate]);

  const weekDates = useMemo(() => {
    const dow = getDayOfWeek(cursorDate);
    const sunday = addDays(cursorDate, -dow);
    return eachDateInRange(sunday, addDays(sunday, 6));
  }, [cursorDate]);

  const navigateCursor = (dir: -1 | 1) => {
    if (viewMode === 'month') {
      const dt = parseISODate(cursorDate);
      const next = formatISODate(
        new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + dir, 1))
      );
      setCursorDate(next);
    } else if (viewMode === 'week') {
      setCursorDate(addDays(cursorDate, dir * 7));
    } else {
      const next = addDays(selectedDate, dir);
      setSelectedDate(next);
      setCursorDate(next);
    }
  };

  const selectedSessions = useMemo(
    () => getEffectiveSessionsForDate(selectedDate, engineSlice),
    [selectedDate, engineSlice]
  );

  const selectedContext = useMemo(
    () =>
      resolveDayScheduleContext(
        selectedDate,
        workingDays,
        academicEvents,
        semesterStartDate,
        semesterEndDate
      ),
    [selectedDate, workingDays, academicEvents, semesterStartDate, semesterEndDate]
  );

  const selectedAcademicEvents = useMemo(
    () => academicEvents.filter((e) => e.startDate <= selectedDate && selectedDate <= e.endDate),
    [academicEvents, selectedDate]
  );

  const selectedProductivity = useMemo(
    () => productivityEvents.filter((p) => p.date === selectedDate),
    [productivityEvents, selectedDate]
  );

  const selectedGoogleEvents = useMemo(
    () => googleCalendarEvents.filter((g) => g.date === selectedDate),
    [googleCalendarEvents, selectedDate]
  );

  const headerTitle = useMemo(() => {
    const dt = parseISODate(cursorDate);
    if (viewMode === 'month') {
      return `${MONTH_NAMES[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
    }
    if (viewMode === 'week') {
      return `Week of ${weekDates[0]} to ${weekDates[6]}`;
    }
    return selectedDate;
  }, [cursorDate, viewMode, weekDates, selectedDate]);

  const openModal = (mode: 'academic' | 'extra_class' | 'productivity') => {
    setModalError(null);
    setEvStart(selectedDate);
    setEvEnd(selectedDate);
    setExSubjectId(subjects[0]?.id || 0);
    setModalMode(mode);
  };

  const runAction = async (fn: () => Promise<void>, fallbackMsg: string) => {
    setActionError(null);
    try {
      await fn();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : fallbackMsg);
    }
  };

  const submitAcademicEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim()) return;
    if (evEnd < evStart) {
      setModalError('End date must be on or after start date.');
      return;
    }
    setModalError(null);
    setModalBusy(true);
    try {
      await onCreateAcademicEvent({
        title: evTitle.trim(),
        eventType: evType,
        startDate: evStart,
        endDate: evEnd,
        affectsAttendance: evAffects,
        substituteDayOfWeek:
          evType === 'special_working_day' && evSubDay !== '' ? Number(evSubDay) : null,
        description: evDesc.trim(),
      });
      setEvTitle('');
      setEvDesc('');
      setModalMode('none');
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to save event.');
    } finally {
      setModalBusy(false);
    }
  };

  const submitExtraClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exSubjectId) return;
    if (exEnd <= exStart) {
      setModalError('End time must be after start time.');
      return;
    }
    setModalError(null);
    setModalBusy(true);
    try {
      await onAddExtraClass({
        subjectId: exSubjectId,
        date: selectedDate,
        startTime: exStart,
        endTime: exEnd,
        status: exStatus,
        notes: exNotes.trim(),
      });
      setExNotes('');
      setModalMode('none');
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to add extra class.');
    } finally {
      setModalBusy(false);
    }
  };

  const submitProductivity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prTitle.trim()) return;
    if (prEnd <= prStart) {
      setModalError('End time must be after start time.');
      return;
    }
    setModalError(null);
    setModalBusy(true);
    try {
      await onCreateProductivity({
        title: prTitle.trim(),
        category: prCat,
        date: selectedDate,
        startTime: prStart,
        endTime: prEnd,
        completed: false,
        priority: 'medium',
        notes: '',
      });
      setPrTitle('');
      setModalMode('none');
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to save productivity block.');
    } finally {
      setModalBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 aw-card-3d px-5 py-3.5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              setSelectedDate(todayDate);
              setCursorDate(todayDate);
            }}
            className="px-3 py-1.5 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md whitespace-nowrap"
          >
            Today
          </button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => navigateCursor(-1)}
              aria-label="Previous"
              className="p-1.5 text-muted hover:bg-subtle rounded-md"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => navigateCursor(1)}
              aria-label="Next"
              className="p-1.5 text-muted hover:bg-subtle rounded-md"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <h2 className="text-base font-semibold text-ink font-mono tabular-nums">
            {headerTitle}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-subtle border border-rule rounded-md">
            {(['month', 'week', 'day'] as ViewMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                className={`px-3 py-1 text-xs font-medium rounded-md capitalize transition-colors ${
                  viewMode === mode
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          {onImportAcademicEvents && (
            <button
              type="button"
              onClick={() => {
                setModalError(null);
                setImportDraftRows([]);
                setModalMode('import_calendar');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              Import Calendar
            </button>
          )}

          {onConnectGoogleCalendar && onSyncGoogleCalendar && (
            <button
              type="button"
              disabled={syncingCalendar}
              onClick={calendarConnected ? onSyncGoogleCalendar : onConnectGoogleCalendar}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-accent bg-accent-soft border border-accent/35 hover:bg-accent/15 rounded-md whitespace-nowrap disabled:opacity-50"
            >
              <CalendarDays className="w-3.5 h-3.5" />
              {syncingCalendar
                ? 'Syncing GCal…'
                : calendarConnected
                ? 'Sync GCal'
                : 'Connect GCal'}
            </button>
          )}

          <button
            type="button"
            onClick={() => openModal('academic')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium aw-btn-3d whitespace-nowrap transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Holiday / Event
          </button>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted px-1">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-safe" /> Attended
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-crit" /> Missed
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-accent" /> Upcoming Class
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-warn" /> Planned Absence
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-crit/80" /> Holiday / Exam
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-xs bg-stamp" /> Productivity Block
        </span>
      </div>

      {actionError && (
        <div className="p-3 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md flex items-center justify-between gap-2">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-crit/80 hover:text-crit"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Calendar + Daily Inspector Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-8 aw-card-3d overflow-hidden">
          {viewMode === 'month' && (
            <>
              <div className="grid grid-cols-7 border-b border-rule bg-subtle/80">
                {DAY_LABELS.map((d) => (
                  <div
                    key={d}
                    className="py-2.5 px-2 text-center text-[11px] font-semibold text-muted"
                  >
                    {d}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 divide-x divide-y divide-rule">
                {monthGridDates.map((d) => {
                  const sessions = getEffectiveSessionsForDate(d, engineSlice);
                  const dayEvents = academicEvents.filter(
                    (ev) => ev.startDate <= d && d <= ev.endDate
                  );
                  const prods = productivityEvents.filter((p) => p.date === d);
                  const gcalEvents = googleCalendarEvents.filter((g) => g.date === d);
                  const isCurrentMonth = d.slice(0, 7) === cursorDate.slice(0, 7);
                  const isSelected = d === selectedDate;
                  const isToday = d === todayDate;

                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setSelectedDate(d)}
                      className={`min-h-[104px] p-1.5 text-left align-top flex flex-col gap-1 transition-colors ${
                        isSelected
                          ? 'bg-accent-soft ring-1 ring-inset ring-accent'
                          : isCurrentMonth
                          ? 'bg-surface hover:bg-subtle/60'
                          : 'bg-subtle/50 text-muted hover:bg-subtle/70'
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span
                          className={`text-xs font-mono tabular-nums px-1.5 py-0.5 rounded ${
                            isToday
                              ? 'bg-accent text-accent-ink font-semibold'
                              : isCurrentMonth
                              ? 'text-ink'
                              : 'text-muted/70'
                          }`}
                        >
                          {Number(d.slice(8, 10))}
                        </span>
                        {sessions.length > 0 && (
                          <span className="text-[10px] font-mono text-muted">
                            {sessions.length}c
                          </span>
                        )}
                      </div>

                      <div className="space-y-0.5 w-full overflow-hidden">
                        {dayEvents.slice(0, 1).map((ev) => (
                          <div
                            key={ev.id}
                            className="px-1.5 py-0.5 rounded text-[10px] font-medium truncate bg-stamp-soft text-stamp border border-stamp/35"
                          >
                            {ev.title}
                          </div>
                        ))}
                        {sessions.slice(0, 2).map((s) => (
                          <div
                            key={s.key}
                            className={`px-1.5 py-0.5 rounded text-[10px] truncate border ${getStatusClasses(
                              s.status
                            )}`}
                          >
                            {s.startTime} {s.subjectCode || s.subjectName}
                          </div>
                        ))}
                        {prods.slice(0, 1).map((p) => (
                          <div
                            key={p.id}
                            className="px-1.5 py-0.5 rounded text-[10px] truncate bg-stamp-soft text-stamp border border-stamp/35"
                          >
                            {p.title}
                          </div>
                        ))}
                        {gcalEvents.slice(0, 1).map((g) => (
                          <div
                            key={g.id}
                            className="px-1.5 py-0.5 rounded text-[10px] truncate bg-accent-soft text-accent border border-accent/35"
                          >
                            GCal: {g.summary}
                          </div>
                        ))}
                        {sessions.length + dayEvents.length + prods.length + gcalEvents.length > 3 && (
                          <div className="text-[10px] text-muted pl-1 font-mono">
                            +{sessions.length + dayEvents.length + prods.length + gcalEvents.length - 3} more
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {viewMode === 'week' && (
            <div className="grid grid-cols-1 sm:grid-cols-7 divide-y sm:divide-y-0 sm:divide-x divide-rule">
              {weekDates.map((d) => {
                const sessions = getEffectiveSessionsForDate(d, engineSlice);
                const dayEvents = academicEvents.filter(
                  (ev) => ev.startDate <= d && d <= ev.endDate
                );
                const prods = productivityEvents.filter((p) => p.date === d);
                const gcalEvents = googleCalendarEvents.filter((g) => g.date === d);
                const isSelected = d === selectedDate;
                const dow = getDayOfWeek(d);
                return (
                  <div
                    key={d}
                    onClick={() => setSelectedDate(d)}
                    className={`min-h-[340px] p-2.5 cursor-pointer space-y-2 transition-colors ${
                      isSelected
                        ? 'bg-accent-soft'
                        : 'bg-surface hover:bg-subtle/60'
                    }`}
                  >
                    <div className="pb-2 border-b border-rule flex items-center justify-between">
                      <span className="text-xs font-semibold text-ink">
                        {DAY_LABELS[dow]}
                      </span>
                      <span
                        className={`text-xs font-mono px-1.5 py-0.5 rounded ${
                          d === todayDate
                            ? 'bg-accent text-accent-ink font-semibold'
                            : 'text-muted'
                        }`}
                      >
                        {d.slice(5)}
                      </span>
                    </div>

                    {dayEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="p-1.5 rounded border border-stamp/35 bg-stamp-soft text-[11px] text-stamp font-medium"
                      >
                        {ev.title}
                      </div>
                    ))}

                    {sessions.map((s) => (
                      <div
                        key={s.key}
                        className={`p-1.5 rounded border text-[11px] space-y-0.5 ${getStatusClasses(
                          s.status
                        )}`}
                      >
                        <div className="font-semibold truncate">{s.subjectName}</div>
                        <div className="font-mono text-[10px] opacity-80">
                          {s.startTime}–{s.endTime}
                        </div>
                      </div>
                    ))}

                    {prods.map((p) => (
                      <div
                        key={p.id}
                        className="p-1.5 rounded border border-stamp/35 bg-stamp-soft text-[11px] text-ink"
                      >
                        <div className="font-medium truncate">{p.title}</div>
                        <div className="font-mono text-[10px] opacity-80">
                          {p.startTime}–{p.endTime}
                        </div>
                      </div>
                    ))}

                    {gcalEvents.map((g) => (
                      <div
                        key={g.id}
                        className="p-1.5 rounded border border-accent/35 bg-accent-soft text-[11px] text-accent"
                      >
                        <div className="font-medium truncate">GCal: {g.summary}</div>
                        <div className="font-mono text-[10px] opacity-80">
                          {g.isAllDay ? 'All day' : `${g.startTime}–${g.endTime}`}
                        </div>
                      </div>
                    ))}

                    {dayEvents.length === 0 &&
                      sessions.length === 0 &&
                      prods.length === 0 &&
                      gcalEvents.length === 0 && (
                        <p className="text-[11px] text-muted pt-2">Free day</p>
                      )}
                  </div>
                );
              })}
            </div>
          )}

          {viewMode === 'day' && (
            <div className="p-6 space-y-4">
              <div className="flex items-center justify-between border-b border-rule pb-3">
                <div>
                  <h3 className="text-base font-semibold text-ink font-mono">
                    {selectedDate} ({DAY_LABELS[getDayOfWeek(selectedDate)]})
                  </h3>
                  <p className="text-xs text-muted">
                    {selectedContext.isSpecialWorkingDay
                      ? 'Special Working Day'
                      : selectedContext.isHolidayOrExcluded
                      ? 'Holiday / Excluded from Attendance'
                      : selectedContext.isWorkingDay
                      ? 'Regular Working Day'
                      : 'Non-Working Day'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openModal('extra_class')}
                    disabled={subjects.length === 0}
                    className="px-3 py-1.5 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md disabled:opacity-40"
                  >
                    + Extra Class
                  </button>
                  <button
                    type="button"
                    onClick={() => openModal('productivity')}
                    className="px-3 py-1.5 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md"
                  >
                    + Productivity Block
                  </button>
                </div>
              </div>

              {selectedSessions.length === 0 &&
              selectedAcademicEvents.length === 0 &&
              selectedProductivity.length === 0 &&
              selectedGoogleEvents.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted">
                  No scheduled classes, holidays, or personal blocks on {selectedDate}.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {selectedAcademicEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-3 rounded-md border border-stamp/35 bg-stamp-soft flex items-center justify-between"
                    >
                      <div>
                        <div className="text-xs font-semibold text-stamp">{ev.title}</div>
                        <div className="text-[11px] text-stamp capitalize">
                          {ev.eventType.replace(/_/g, ' ')} ·{' '}
                          {ev.affectsAttendance ? 'Classes excluded' : 'Classes run normally'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => runAction(() => onDeleteAcademicEvent(ev.id), 'Failed to delete event.')}
                        className="p-1.5 text-stamp hover:opacity-75"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  {selectedSessions.map((s) => (
                    <div
                      key={s.key}
                      className={`p-3.5 rounded-md border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${getStatusClasses(
                        s.status
                      )}`}
                    >
                      <div>
                        <div className="text-sm font-semibold">{s.subjectName}</div>
                        <div className="text-xs font-mono tabular-nums opacity-80">
                          {s.startTime}–{s.endTime} · {getStatusLabel(s.status)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            runAction(() => onMarkAttendance(s, 'attended'), 'Failed to mark attendance.')
                          }
                          className="px-2.5 py-1 text-xs font-medium bg-surface border border-rule rounded hover:bg-safe-soft text-safe"
                        >
                          Attended
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            runAction(() => onMarkAttendance(s, 'missed'), 'Failed to mark attendance.')
                          }
                          className="px-2.5 py-1 text-xs font-medium bg-surface border border-rule rounded hover:bg-crit-soft text-crit"
                        >
                          Missed
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            runAction(() => onMarkAttendance(s, 'cancelled'), 'Failed to cancel class.')
                          }
                          className="px-2.5 py-1 text-xs font-medium bg-surface border border-rule rounded hover:bg-subtle text-muted"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ))}
                  {selectedProductivity.map((p) => (
                    <div
                      key={p.id}
                      className="p-3 rounded-md border border-stamp/35 bg-stamp-soft flex items-center justify-between"
                    >
                      <div>
                        <div className="text-xs font-semibold text-ink">{p.title}</div>
                        <div className="text-[11px] text-stamp font-mono">
                          {p.startTime}–{p.endTime} · {p.category}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          runAction(() => onDeleteProductivity(p.id), 'Failed to delete productivity block.')
                        }
                        className="p-1.5 text-stamp/80 hover:text-stamp"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  {selectedGoogleEvents.map((g) => (
                    <div
                      key={g.id}
                      className="p-3 rounded-md border border-accent/35 bg-accent-soft flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-xs font-semibold text-ink">{g.summary}</div>
                        <div className="text-[11px] text-accent font-mono">
                          {g.isAllDay ? 'All day' : `${g.startTime}–${g.endTime}`} · Google Calendar
                        </div>
                      </div>
                      {g.htmlLink && (
                        <a
                          href={g.htmlLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-accent hover:underline"
                        >
                          Open
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Daily Inspector Sidebar */}
        <div className="xl:col-span-4 aw-card-3d p-5 space-y-5">
          <div className="border-b border-rule pb-3 flex items-start justify-between gap-2">
            <div>
              <div className="text-xs text-muted">Selected Date</div>
              <h3 className="text-base font-bold text-ink font-mono tabular-nums">
                {selectedDate} · {DAY_LABELS[getDayOfWeek(selectedDate)]}
              </h3>
              <p className="text-xs text-muted mt-0.5">
                {selectedContext.isSpecialWorkingDay
                  ? 'Special Working Day (classes active)'
                  : selectedContext.isHolidayOrExcluded
                  ? 'Holiday / Exam (classes excluded)'
                  : selectedContext.isWorkingDay
                  ? 'Regular Working Day'
                  : 'Weekend / Non-Working Day'}
              </p>
            </div>
            <CalendarDays className="w-5 h-5 text-accent shrink-0" />
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => openModal('extra_class')}
              disabled={subjects.length === 0}
              className="px-3 py-1.5 text-xs font-medium text-ink bg-subtle/80 border border-rule hover:bg-subtle rounded-md disabled:opacity-40"
            >
              + Extra Class
            </button>
            <button
              type="button"
              onClick={() => openModal('productivity')}
              className="px-3 py-1.5 text-xs font-medium text-ink bg-subtle/80 border border-rule hover:bg-subtle rounded-md"
            >
              + Productivity Block
            </button>
            <button
              type="button"
              onClick={() => openModal('academic')}
              className="px-3 py-1.5 text-xs font-medium text-ink bg-subtle/80 border border-rule hover:bg-subtle rounded-md"
            >
              + Holiday / Event
            </button>
          </div>

          {selectedAcademicEvents.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-ink">Academic Calendar Events</h4>
              {selectedAcademicEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="p-3 rounded-md border border-stamp/35 bg-stamp-soft flex items-start justify-between gap-2"
                >
                  <div>
                    <div className="text-xs font-semibold text-stamp">{ev.title}</div>
                    <div className="text-[11px] text-stamp capitalize">
                      {ev.eventType.replace(/_/g, ' ')} ·{' '}
                      {ev.affectsAttendance ? 'Excluded from attendance' : 'Informational'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => runAction(() => onDeleteAcademicEvent(ev.id), 'Failed to delete event.')}
                    aria-label="Delete event"
                    className="p-1 text-stamp hover:opacity-75"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-ink">
              Scheduled Classes ({selectedSessions.length})
            </h4>
            {selectedSessions.length === 0 ? (
              <p className="text-xs text-muted py-2">
                No classes scheduled on this date.
              </p>
            ) : (
              <div className="space-y-2">
                {selectedSessions.map((sess) => (
                  <div
                    key={sess.key}
                    className={`p-3 rounded-md border space-y-2 ${getStatusClasses(sess.status)}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold">{sess.subjectName}</div>
                        <div className="text-[11px] font-mono tabular-nums opacity-80">
                          {sess.startTime}–{sess.endTime} · {getStatusLabel(sess.status)}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          runAction(() => onMarkAttendance(sess, 'attended'), 'Failed to mark attendance.')
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-surface border border-rule rounded text-safe hover:bg-safe-soft"
                      >
                        <Check className="w-3 h-3" /> Attended
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          runAction(() => onMarkAttendance(sess, 'missed'), 'Failed to mark attendance.')
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-surface border border-rule rounded text-crit hover:bg-crit-soft"
                      >
                        <X className="w-3 h-3" /> Missed
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          runAction(() => onMarkAttendance(sess, 'cancelled'), 'Failed to cancel class.')
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-surface border border-rule rounded text-muted hover:bg-subtle"
                      >
                        <Slash className="w-3 h-3" /> Cancel
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {selectedProductivity.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-ink">Personal Productivity</h4>
              {selectedProductivity.map((p) => (
                <div
                  key={p.id}
                  className="p-3 rounded-md border border-stamp/35 bg-stamp-soft flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-xs font-semibold text-ink">{p.title}</div>
                    <div className="text-[11px] text-stamp font-mono">
                      {p.startTime}–{p.endTime} · {p.category}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      runAction(() => onDeleteProductivity(p.id), 'Failed to delete productivity block.')
                    }
                    aria-label="Delete productivity event"
                    className="p-1 text-stamp/80 hover:text-stamp"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {selectedGoogleEvents.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-ink">Google Calendar Events</h4>
              {selectedGoogleEvents.map((g) => (
                <div
                  key={g.id}
                  className="p-3 rounded-md border border-accent/35 bg-accent-soft flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-ink truncate">{g.summary}</div>
                    <div className="text-[11px] text-accent font-mono">
                      {g.isAllDay ? 'All day' : `${g.startTime}–${g.endTime}`} · Google Calendar
                    </div>
                  </div>
                  {g.htmlLink && (
                    <a
                      href={g.htmlLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-accent hover:underline shrink-0"
                    >
                      Open
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Modals */}
      {modalMode !== 'none' && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4 overflow-y-auto">
          <div
            className={`aw-card-3d w-full p-6 space-y-4 shadow-lg ${
              modalMode === 'import_calendar' ? 'max-w-4xl max-h-[90vh] overflow-y-auto' : 'max-w-md'
            }`}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-ink">
                {modalMode === 'import_calendar'
                  ? 'Import Academic Calendar Document'
                  : modalMode === 'academic'
                  ? 'Add Holiday / Academic Event'
                  : modalMode === 'extra_class'
                  ? `Add Extra Class (${selectedDate})`
                  : `Add Productivity Block (${selectedDate})`}
              </h3>
              <button
                type="button"
                onClick={() => setModalMode('none')}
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

            {modalMode === 'import_calendar' && onImportAcademicEvents && (
              <div className="space-y-4">
                <CalendarImporter rows={importDraftRows} onChange={setImportDraftRows} />
                <div className="flex justify-end gap-2 pt-2 border-t border-rule">
                  <button
                    type="button"
                    onClick={() => setModalMode('none')}
                    className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={importingEvents || importDraftRows.filter((r) => r.title.trim()).length === 0}
                    onClick={async () => {
                      const valid = importDraftRows
                        .filter((r) => r.title.trim() && r.startDate)
                        .map((r) => ({
                          title: r.title.trim(),
                          eventType: r.eventType,
                          startDate: r.startDate,
                          endDate:
                            r.endDate && r.endDate >= r.startDate ? r.endDate : r.startDate,
                          affectsAttendance: r.affectsAttendance,
                          substituteDayOfWeek: r.substituteDayOfWeek,
                          description: r.description,
                        }));
                      if (valid.length === 0) return;
                      setModalError(null);
                      setImportingEvents(true);
                      try {
                        await onImportAcademicEvents(valid);
                        setModalMode('none');
                      } catch (err: unknown) {
                        setModalError(
                          err instanceof Error ? err.message : 'Failed to save imported events.'
                        );
                      } finally {
                        setImportingEvents(false);
                      }
                    }}
                    className="px-4 py-2 text-xs font-medium aw-btn-3d disabled:opacity-50"
                  >
                    {importingEvents
                      ? 'Saving Events...'
                      : `Save ${importDraftRows.filter((r) => r.title.trim()).length} Events to Calendar`}
                  </button>
                </div>
              </div>
            )}

            {modalMode === 'academic' && (
              <form onSubmit={submitAcademicEvent} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Title</label>
                  <input
                    type="text"
                    required
                    value={evTitle}
                    onChange={(e) => setEvTitle(e.target.value)}
                    placeholder="e.g. Diwali Break or Mid-Sem Exam"
                    className="w-full px-3 py-2 bg-surface border border-rule text-ink placeholder:text-muted/70 rounded-md text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Event Type</label>
                  <select
                    value={evType}
                    onChange={(e) => {
                      const next = e.target.value as AcademicEventType;
                      setEvType(next);
                      setEvAffects(
                        !['college_event', 'internal_assessment'].includes(next)
                      );
                    }}
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                  >
                    <option value="public_holiday">Public Holiday</option>
                    <option value="college_holiday">College Holiday</option>
                    <option value="semester_holiday">Semester Holiday</option>
                    <option value="vacation">Vacation Period</option>
                    <option value="exam">Examination Period</option>
                    <option value="internal_assessment">Internal Assessment</option>
                    <option value="special_working_day">Special Working Day</option>
                    <option value="college_event">College Event</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-ink mb-1">Start Date</label>
                    <input
                      type="date"
                      value={evStart}
                      onChange={(e) => {
                        const nextStart = e.target.value;
                        setEvStart(nextStart);
                        if (evEnd < nextStart) setEvEnd(nextStart);
                      }}
                      className="w-full px-3 py-2 bg-surface border border-rule text-ink rounded-md text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink mb-1">End Date</label>
                    <input
                      type="date"
                      value={evEnd}
                      min={evStart}
                      onChange={(e) => setEvEnd(e.target.value)}
                      className="w-full px-3 py-2 bg-surface border border-rule text-ink rounded-md text-xs font-mono"
                    />
                  </div>
                </div>
                {evType === 'special_working_day' ? (
                  <div>
                    <label className="block text-xs font-medium text-ink mb-1">
                      Timetable Followed
                    </label>
                    <select
                      value={evSubDay}
                      onChange={(e) => setEvSubDay(e.target.value)}
                      className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                    >
                      <option value="">Same Weekday Timetable</option>
                      {DAY_LABELS.map((dn, idx) => (
                        <option key={dn} value={idx}>
                          {dn} Timetable
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <label className="flex items-center gap-2 text-xs text-ink cursor-pointer">
                    <input
                      type="checkbox"
                      checked={evAffects}
                      onChange={(e) => setEvAffects(e.target.checked)}
                      className="rounded border-rule accent-[var(--aw-accent)]"
                    />
                    <span>Exclude scheduled classes on these dates</span>
                  </label>
                )}
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setModalMode('none')}
                    className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalBusy}
                    className="px-4 py-2 text-xs font-medium aw-btn-3d disabled:opacity-50"
                  >
                    {modalBusy ? 'Saving...' : 'Save Event'}
                  </button>
                </div>
              </form>
            )}

            {modalMode === 'extra_class' && (
              <form onSubmit={submitExtraClass} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Subject</label>
                  <select
                    value={exSubjectId}
                    onChange={(e) => setExSubjectId(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                  >
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-ink mb-1">Start</label>
                    <input
                      type="time"
                      value={exStart}
                      onChange={(e) => setExStart(e.target.value)}
                      className="w-full px-3 py-2 bg-surface border border-rule text-ink rounded-md text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink mb-1">End</label>
                    <input
                      type="time"
                      value={exEnd}
                      onChange={(e) => setExEnd(e.target.value)}
                      className="w-full px-3 py-2 bg-surface border border-rule text-ink rounded-md text-xs font-mono"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Status</label>
                  <select
                    value={exStatus}
                    onChange={(e) =>
                      setExStatus(e.target.value as 'upcoming' | 'attended' | 'missed')
                    }
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                  >
                    <option value="upcoming">Upcoming</option>
                    <option value="attended">Attended</option>
                    <option value="missed">Missed</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Notes</label>
                  <input
                    type="text"
                    value={exNotes}
                    onChange={(e) => setExNotes(e.target.value)}
                    placeholder="Extra lab or makeup lecture"
                    className="w-full px-3 py-2 bg-surface border border-rule text-ink placeholder:text-muted/70 rounded-md text-xs"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setModalMode('none')}
                    className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalBusy}
                    className="px-4 py-2 text-xs font-medium aw-btn-3d disabled:opacity-50"
                  >
                    {modalBusy ? 'Adding...' : 'Add Class'}
                  </button>
                </div>
              </form>
            )}

            {modalMode === 'productivity' && (
              <form onSubmit={submitProductivity} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Task / Session Title</label>
                  <input
                    type="text"
                    required
                    value={prTitle}
                    onChange={(e) => setPrTitle(e.target.value)}
                    placeholder="e.g. Build REST API for Hackathon"
                    className="w-full px-3 py-2 bg-surface border border-rule text-ink placeholder:text-muted/70 rounded-md text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Category</label>
                  <select
                    value={prCat}
                    onChange={(e) => setPrCat(e.target.value)}
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                  >
                    <option value="coding">Coding</option>
                    <option value="project">Project</option>
                    <option value="hackathon">Hackathon</option>
                    <option value="learning">Learning Tech</option>
                    <option value="goal">Personal Goal</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-ink mb-1">Start</label>
                    <input
                      type="time"
                      value={prStart}
                      onChange={(e) => setPrStart(e.target.value)}
                      className="w-full px-3 py-2 bg-surface border border-rule text-ink rounded-md text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ink mb-1">End</label>
                    <input
                      type="time"
                      value={prEnd}
                      onChange={(e) => setPrEnd(e.target.value)}
                      className="w-full px-3 py-2 bg-surface border border-rule text-ink rounded-md text-xs font-mono"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setModalMode('none')}
                    className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={modalBusy}
                    className="px-4 py-2 text-xs font-medium aw-btn-3d disabled:opacity-50"
                  >
                    {modalBusy ? 'Saving...' : 'Save Block'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
