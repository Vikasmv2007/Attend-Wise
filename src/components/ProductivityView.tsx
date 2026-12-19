import React, { useMemo, useState } from 'react';
import { Check, CheckCircle2, Code2, Compass, Plus, Rocket, Trash2 } from 'lucide-react';
import {
  EngineInput,
  findProductivityDays,
  simulateDayAbsence,
} from '../lib/attendanceEngine.ts';
import { ProductivityCategory, ProductivityEvent } from '../types/attendwise.ts';

interface Props {
  engineInput: EngineInput;
  productivityEvents: ProductivityEvent[];
  onCreateProductivity: (payload: Omit<ProductivityEvent, 'id' | 'userId'>) => Promise<void>;
  onToggleComplete: (event: ProductivityEvent) => Promise<void>;
  onDeleteProductivity: (id: number) => Promise<void>;
}

const CATEGORIES: Array<{ value: ProductivityCategory; label: string }> = [
  { value: 'coding', label: 'Coding Practice' },
  { value: 'project', label: 'Project Building' },
  { value: 'hackathon', label: 'Hackathon Prep' },
  { value: 'learning', label: 'New Technology' },
  { value: 'goal', label: 'Personal Goal' },
];

export function ProductivityView({
  engineInput,
  productivityEvents,
  onCreateProductivity,
  onToggleComplete,
  onDeleteProductivity,
}: Props) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<ProductivityCategory>('coding');
  const [date, setDate] = useState(engineInput.referenceDate);
  const [startTime, setStartTime] = useState('16:00');
  const [endTime, setEndTime] = useState('18:00');
  const [priority, setPriority] = useState<'low' | 'medium' | 'high'>('medium');
  const [notes, setNotes] = useState('');
  const [filterCat, setFilterCat] = useState<string>('all');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const freeDays = useMemo(
    () => findProductivityDays(engineInput, productivityEvents, 21),
    [engineInput, productivityEvents]
  );

  const selectedDateImpact = useMemo(
    () => simulateDayAbsence(date, engineInput),
    [date, engineInput]
  );

  const filteredEvents = useMemo(() => {
    if (filterCat === 'all') return productivityEvents;
    return productivityEvents.filter((e) => e.category === filterCat);
  }, [productivityEvents, filterCat]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (endTime <= startTime) {
      setErrorMsg('End time must be after start time.');
      return;
    }
    setErrorMsg(null);
    setBusy(true);
    try {
      await onCreateProductivity({
        title: title.trim(),
        category,
        date,
        startTime,
        endTime,
        completed: false,
        priority,
        notes: notes.trim(),
      });
      setTitle('');
      setNotes('');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create productivity block.');
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (fn: () => Promise<void>, fallbackMsg: string) => {
    setErrorMsg(null);
    setBusy(true);
    try {
      await fn();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : fallbackMsg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold font-display text-ink tracking-tight">
          Productivity &amp; Free-Day Planner
        </h1>
        <p className="text-xs text-muted mt-0.5">
          Balance coding, projects, hackathons, and learning alongside your college timetable with clear attendance visibility.
        </p>
      </div>

      {errorMsg && (
        <div className="p-3 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md">
          {errorMsg}
        </div>
      )}

      {/* Free Day Explorer */}
      <div className="aw-card-3d p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-ink flex items-center gap-2">
              <Compass className="w-4 h-4 text-accent" />
              Upcoming 21-Day Availability Explorer
            </h2>
            <p className="text-xs text-muted">
              Click any date below to inspect its attendance impact and schedule a personal focus block.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-[11px] text-muted">
            <span>Holiday / Off Day</span>
            <span>· Attendance-Safe</span>
            <span>· Classes Active (Caution)</span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
          {freeDays.map((day) => {
            const isSelected = day.date === date;
            const tone =
              day.reason === 'holiday' || day.reason === 'non_working_day'
                ? 'bg-safe-soft border-safe/30 text-ink'
                : day.reason === 'attendance_safe_day'
                ? 'bg-accent-soft border-accent/30 text-ink'
                : 'bg-subtle/70 border-rule text-ink';

            return (
              <button
                key={day.date}
                type="button"
                onClick={() => setDate(day.date)}
                className={`p-2.5 rounded-md border text-left transition-colors ${tone} ${
                  isSelected
                    ? 'ring-2 ring-accent'
                    : 'hover:border-ink/30'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                  <span>{day.dayName}</span>
                  <span>{day.date.slice(5)}</span>
                </div>
                <div className="text-xs font-semibold mt-1 truncate">
                  {day.reason === 'holiday'
                    ? 'Holiday'
                    : day.reason === 'non_working_day'
                    ? 'Free Day'
                    : day.reason === 'attendance_safe_day'
                    ? `${day.scheduledClassCount}c (Safe)`
                    : `${day.scheduledClassCount}c (Req)`}
                </div>
                {day.existingProductivityCount > 0 && (
                  <div className="text-[10px] text-stamp mt-0.5 font-mono tabular-nums">
                    {day.existingProductivityCount} task{day.existingProductivityCount === 1 ? '' : 's'}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* Selected Day Attendance-Aware Scheduling Advisory */}
        <div className="p-3.5 rounded-md bg-subtle/70 border border-rule text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <span className="font-semibold text-ink font-mono tabular-nums">
              {date}:
            </span>{' '}
            {selectedDateImpact.isHoliday ? (
              <span className="text-safe">
                College holiday ({selectedDateImpact.holidayTitle}) — full day available for projects or hackathons.
              </span>
            ) : selectedDateImpact.scheduledClasses.length === 0 ? (
              <span className="text-safe">
                No classes scheduled — full day open for personal development.
              </span>
            ) : selectedDateImpact.allSafeImmediate && selectedDateImpact.allSafeSemester ? (
              <span className="text-ink">
                {selectedDateImpact.scheduledClasses.length} classes scheduled. Schedule around class hours, or note that attendance remains above thresholds even if a day off is taken.
              </span>
            ) : (
              <span className="text-warn">
                {selectedDateImpact.scheduledClasses.length} classes scheduled and one or more subjects require attendance. Plan productivity blocks outside class hours.
              </span>
            )}
          </div>
          <span className="font-mono tabular-nums text-[11px] text-muted shrink-0">
            {selectedDateImpact.scheduledClasses.length} classes on {date}
          </span>
        </div>
      </div>

      {/* Add Task + Task List Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-5 aw-card-3d p-5 space-y-4"
        >
          <div className="flex items-center gap-2">
            <Rocket className="w-4 h-4 text-accent" />
            <h2 className="text-base font-semibold text-ink">
              Schedule Focus Block
            </h2>
          </div>

          <div>
            <label className="block text-xs font-medium text-ink mb-1">
              Title
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Implement Graph Algorithms / Smart India Hackathon"
              className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/25 focus:border-accent"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ProductivityCategory)}
                className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
              >
                {CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Priority
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'low' | 'medium' | 'high')}
                className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Date
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-2.5 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                Start
              </label>
              <input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full px-2.5 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink mb-1">
                End
              </label>
              <input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="w-full px-2.5 py-2 border border-rule rounded-md text-xs font-mono bg-surface text-ink"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-ink mb-1">
              Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Milestones, repo links, or study topics"
              className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink placeholder:text-muted/70"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium aw-btn-3d disabled:opacity-50 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            {busy ? 'Saving...' : 'Add to Productivity Schedule'}
          </button>
        </form>

        <div className="lg:col-span-7 aw-card-3d overflow-hidden">
          <div className="px-5 py-4 border-b border-rule flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2 className="text-base font-semibold text-ink">
              Planned Tasks &amp; Goals
            </h2>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-subtle border border-rule rounded-md">
              {[{ value: 'all', label: 'All' }, ...CATEGORIES.map((c) => ({ value: c.value, label: c.label.split(' ')[0] }))].map(
                (tab) => (
                  <button
                    key={tab.value}
                    type="button"
                    onClick={() => setFilterCat(tab.value)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
                      filterCat === tab.value
                        ? 'bg-surface text-ink shadow-xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    {tab.label}
                  </button>
                )
              )}
            </div>
          </div>

          {filteredEvents.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted">
              <Code2 className="w-6 h-6 text-muted/60 mx-auto mb-2" />
              No productivity events in this view yet. Add a coding, project, or hackathon session on the left.
            </div>
          ) : (
            <div className="divide-y divide-rule">
              {filteredEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="px-5 py-3.5 flex items-start justify-between gap-3 hover:bg-subtle/60"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runAction(() => onToggleComplete(ev), 'Failed to update task status.')
                      }
                      aria-label="Toggle completed"
                      className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 disabled:opacity-50 ${
                        ev.completed
                          ? 'bg-safe border-safe text-surface'
                          : 'border-rule bg-surface hover:border-accent'
                      }`}
                    >
                      {ev.completed && <Check className="w-3 h-3" />}
                    </button>
                    <div className="min-w-0">
                      <div
                        className={`text-xs font-semibold ${
                          ev.completed
                            ? 'line-through text-muted'
                            : 'text-ink'
                        }`}
                      >
                        {ev.title}
                      </div>
                      <div className="text-[11px] text-muted font-mono tabular-nums mt-0.5">
                        {ev.date} · {ev.startTime}–{ev.endTime} ·{' '}
                        <span className="font-sans capitalize">
                          {ev.category} · {ev.priority} priority
                        </span>
                      </div>
                      {ev.notes && (
                        <p className="text-xs text-muted mt-1">{ev.notes}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {ev.completed && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-safe" />
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runAction(() => onDeleteProductivity(ev.id), 'Failed to delete task.')
                      }
                      aria-label="Delete task"
                      className="p-1 text-muted hover:text-crit disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
