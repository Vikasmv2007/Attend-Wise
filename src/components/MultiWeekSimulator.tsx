import { useMemo, useState } from 'react';
import {
  CalendarRange,
  CheckCircle2,
  Minus,
  Plus,
  RotateCcw,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import {
  EngineInput,
  simulateMultiWeekPlan,
} from '../lib/attendanceEngine.ts';
import { formatPct, RiskLabel } from './StatusText.tsx';

interface Props {
  engineInput: EngineInput;
  onCommitLeaveWeekEntries: (
    entries: Array<{
      date: string;
      subjectId: number | null;
      slotId: number | null;
      reason: string;
    }>
  ) => Promise<void>;
}

export function MultiWeekSimulator({
  engineInput,
  onCommitLeaveWeekEntries,
}: Props) {
  const [weekCount, setWeekCount] = useState<number>(8);
  const [skipsByWeek, setSkipsByWeek] = useState<Record<number, number>>({});
  const [leaveWeeks, setLeaveWeeks] = useState<Record<number, boolean>>({});
  const [committing, setCommitting] = useState(false);
  const [commitMessage, setCommitMessage] = useState<string | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);

  // Next-Semester Budget Calculator state
  const [nextWeeks, setNextWeeks] = useState<number>(16);
  const [classesPerWeek, setClassesPerWeek] = useState<number>(20);
  const [holidayDays, setHolidayDays] = useState<number>(6);
  const [targetPct, setTargetPct] = useState<number>(
    engineInput.defaultMinAttendance || 75
  );

  const defaultThreshold = engineInput.defaultMinAttendance || 75;

  const simulation = useMemo(
    () =>
      simulateMultiWeekPlan(
        engineInput,
        weekCount,
        skipsByWeek,
        leaveWeeks,
        defaultThreshold
      ),
    [engineInput, weekCount, skipsByWeek, leaveWeeks, defaultThreshold]
  );

  const applyPreset = (preset: 'all' | 'one' | 'two' | 'break') => {
    setCommitMessage(null);
    setCommitError(null);
    if (preset === 'all') {
      setSkipsByWeek({});
      setLeaveWeeks({});
    } else if (preset === 'one') {
      const next: Record<number, number> = {};
      for (let i = 0; i < weekCount; i++) next[i] = 1;
      setSkipsByWeek(next);
      setLeaveWeeks({});
    } else if (preset === 'two') {
      const next: Record<number, number> = {};
      for (let i = 0; i < weekCount; i++) next[i] = 2;
      setSkipsByWeek(next);
      setLeaveWeeks({});
    } else if (preset === 'break') {
      setSkipsByWeek({});
      setLeaveWeeks({ 1: true });
    }
  };

  const adjustWeekSkips = (weekIndex: number, delta: number, maxSessions: number) => {
    setCommitMessage(null);
    setLeaveWeeks((prev) => ({ ...prev, [weekIndex]: false }));
    setSkipsByWeek((prev) => {
      const current = prev[weekIndex] ?? 0;
      const next = Math.max(0, Math.min(maxSessions, current + delta));
      return { ...prev, [weekIndex]: next };
    });
  };

  const toggleLeaveWeek = (weekIndex: number) => {
    setCommitMessage(null);
    setLeaveWeeks((prev) => ({ ...prev, [weekIndex]: !prev[weekIndex] }));
  };

  const handleCommitLeaveWeeks = async () => {
    if (simulation.leaveDatesForBatch.length === 0) return;
    setCommitting(true);
    setCommitError(null);
    setCommitMessage(null);
    try {
      await onCommitLeaveWeekEntries(
        simulation.leaveDatesForBatch.map((item) => ({
          date: item.date,
          subjectId: null,
          slotId: null,
          reason: item.reason,
        }))
      );
      setCommitMessage(
        `Saved ${simulation.leaveDatesForBatch.length} leave day${
          simulation.leaveDatesForBatch.length === 1 ? '' : 's'
        } to your calendar and planned absences.`
      );
    } catch (err: unknown) {
      setCommitError(
        err instanceof Error ? err.message : 'Could not save planned leave weeks.'
      );
    } finally {
      setCommitting(false);
    }
  };

  // Next-Semester Budget math
  const workingDaysPerWeek = Math.max(1, engineInput.workingDays.length || 5);
  const avgClassesPerDay = classesPerWeek / workingDaysPerWeek;
  const rawTotalNextTerm = Math.max(0, Math.round(nextWeeks * classesPerWeek));
  const holidayReduction = Math.round(holidayDays * avgClassesPerDay);
  const netNextTermClasses = Math.max(1, rawTotalNextTerm - holidayReduction);
  const minAttendNextTerm = Math.ceil((targetPct / 100) * netNextTermClasses);
  const safeSkipBudgetNextTerm = Math.max(0, netNextTermClasses - minAttendNextTerm);
  const skipsPerWeekBudget = safeSkipBudgetNextTerm / Math.max(1, nextWeeks);

  // SVG Trajectory Chart coordinates
  const chartW = 680;
  const chartH = 220;
  const padL = 44;
  const padR = 20;
  const padT = 18;
  const padB = 34;
  const innerW = chartW - padL - padR;
  const innerH = chartH - padT - padB;

  const pctValues = simulation.weeks.flatMap((w) => [
    w.baselinePct ?? defaultThreshold,
    w.simulatedPct ?? defaultThreshold,
  ]);
  const minVal = Math.max(0, Math.min(defaultThreshold - 10, ...pctValues) - 5);
  const maxVal = Math.min(100, Math.max(defaultThreshold + 10, ...pctValues) + 4);
  const range = Math.max(10, maxVal - minVal);

  const getX = (idx: number) => {
    if (simulation.weeks.length <= 1) return padL + innerW / 2;
    return padL + (idx / (simulation.weeks.length - 1)) * innerW;
  };
  const getY = (val: number) => padT + innerH - ((val - minVal) / range) * innerH;

  const basePath = simulation.weeks
    .map(
      (w, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getY(w.baselinePct ?? defaultThreshold).toFixed(1)}`
    )
    .join(' ');
  const simPath = simulation.weeks
    .map(
      (w, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getY(w.simulatedPct ?? defaultThreshold).toFixed(1)}`
    )
    .join(' ');
  const areaPath =
    simulation.weeks.length > 0
      ? `${simPath} L ${getX(simulation.weeks.length - 1).toFixed(1)} ${(padT + innerH).toFixed(1)} L ${getX(0).toFixed(1)} ${(padT + innerH).toFixed(1)} Z`
      : '';
  const thresholdY = getY(defaultThreshold);

  const simTileClass =
    simulation.overallStatus === 'critical'
      ? 'aw-tile-coral'
      : simulation.overallStatus === 'warning'
      ? 'aw-tile-amber'
      : 'aw-tile-cobalt';

  return (
    <div className="space-y-6">
      {/* Summary KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="aw-tile-emerald p-5 space-y-1.5">
          <div className="text-xs font-semibold text-safe">If you attend all</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-ink">
            {formatPct(simulation.finalBaselinePct)}
          </div>
          <div className="text-xs text-muted font-mono tabular-nums">
            {simulation.totalScheduledClasses} upcoming classes
          </div>
        </div>

        <div className={`${simTileClass} p-5 space-y-1.5`}>
          <div
            className={`text-xs font-semibold ${
              simulation.overallStatus === 'critical'
                ? 'text-crit'
                : simulation.overallStatus === 'warning'
                ? 'text-warn'
                : 'text-accent'
            }`}
          >
            With this plan
          </div>
          <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-ink">
            {formatPct(simulation.finalSimulatedPct)}
          </div>
          <div className="text-xs font-semibold">
            <RiskLabel status={simulation.overallStatus} />
          </div>
        </div>

        <div className="aw-tile-amber p-5 space-y-1.5">
          <div className="text-xs font-semibold text-warn">Simulated skips</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-ink">
            {simulation.totalPlannedSkips}
          </div>
          <div className="text-xs text-muted">
            Across {weekCount} week{weekCount === 1 ? '' : 's'} horizon
          </div>
        </div>

        <div className="aw-tile-violet p-5 space-y-1.5">
          <div className="text-xs font-semibold text-stamp">Leave weeks marked</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-ink">
            {Object.values(leaveWeeks).filter(Boolean).length}
          </div>
          <div className="text-xs text-muted font-mono tabular-nums">
            {simulation.leaveDatesForBatch.length} calendar days ready
          </div>
        </div>
      </div>

      {/* Controls + Live Trajectory Chart */}
      <div className="aw-card-3d p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-rule pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-accent" />
              <h2 className="text-base font-bold font-display text-ink">
                Multi-week attendance trajectory
              </h2>
            </div>
            <p className="text-xs text-muted">
              Adjust your forecast window or test quick scenarios before committing any leave dates.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => applyPreset('all')}
              className="aw-btn-3d-secondary px-3 py-1.5 text-xs font-semibold"
            >
              Attend all
            </button>
            <button
              type="button"
              onClick={() => applyPreset('one')}
              className="aw-btn-3d-secondary px-3 py-1.5 text-xs font-semibold"
            >
              1 skip / week
            </button>
            <button
              type="button"
              onClick={() => applyPreset('two')}
              className="aw-btn-3d-secondary px-3 py-1.5 text-xs font-semibold"
            >
              2 skips / week
            </button>
            <button
              type="button"
              onClick={() => applyPreset('break')}
              className="aw-btn-3d-secondary px-3 py-1.5 text-xs font-semibold"
            >
              Week 2 break
            </button>
            <button
              type="button"
              onClick={() => applyPreset('all')}
              aria-label="Reset scenario"
              className="aw-btn-3d-secondary p-1.5 text-muted hover:text-ink"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Horizon Slider */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5">
          <label
            htmlFor="mw-horizon"
            className="text-xs font-semibold text-ink whitespace-nowrap flex items-center gap-2"
          >
            <CalendarRange className="w-4 h-4 text-accent" />
            Simulation horizon:
            <span className="font-mono tabular-nums text-accent">{weekCount} weeks</span>
          </label>
          <input
            id="mw-horizon"
            type="range"
            min={2}
            max={16}
            value={weekCount}
            onChange={(e) => setWeekCount(Number(e.target.value))}
            className="flex-1 accent-accent cursor-pointer"
          />
          {simulation.leaveDatesForBatch.length > 0 && (
            <button
              type="button"
              disabled={committing}
              onClick={handleCommitLeaveWeeks}
              className="aw-btn-3d px-4 py-2 text-xs font-semibold whitespace-nowrap disabled:opacity-50"
            >
              {committing
                ? 'Saving leave...'
                : `Commit ${simulation.leaveDatesForBatch.length} leave day${
                    simulation.leaveDatesForBatch.length === 1 ? '' : 's'
                  }`}
            </button>
          )}
        </div>

        {commitMessage && (
          <div className="aw-tile-emerald px-4 py-3 text-xs text-safe font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{commitMessage}</span>
          </div>
        )}
        {commitError && (
          <div className="aw-tile-coral px-4 py-3 text-xs text-crit font-semibold">
            {commitError}
          </div>
        )}

        {/* Vibrant SVG Line Chart */}
        <div className="w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${chartW} ${chartH}`}
            className="w-full min-w-[460px] h-auto"
            role="img"
            aria-label="Multi-week attendance trajectory chart"
          >
            <defs>
              <linearGradient id="mwSimArea" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--aw-accent)" stopOpacity="0.28" />
                <stop offset="100%" stopColor="var(--aw-accent)" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Horizontal grid lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
              const val = minVal + frac * range;
              const y = getY(val);
              return (
                <g key={frac}>
                  <line
                    x1={padL}
                    x2={chartW - padR}
                    y1={y}
                    y2={y}
                    stroke="var(--aw-rule)"
                    strokeWidth="1"
                  />
                  <text
                    x={padL - 8}
                    y={y + 4}
                    textAnchor="end"
                    fill="var(--aw-muted)"
                    fontSize="10"
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    {val.toFixed(0)}%
                  </text>
                </g>
              );
            })}

            {/* Required Threshold line */}
            <line
              x1={padL}
              x2={chartW - padR}
              y1={thresholdY}
              y2={thresholdY}
              stroke="var(--aw-crit)"
              strokeWidth="1.5"
              strokeDasharray="5 4"
            />
            <text
              x={chartW - padR}
              y={Math.max(12, thresholdY - 5)}
              textAnchor="end"
              fill="var(--aw-crit)"
              fontSize="10"
              fontWeight="600"
              fontFamily="IBM Plex Mono, monospace"
            >
              Target {defaultThreshold}%
            </text>

            {/* Filled simulated area */}
            {areaPath && <path d={areaPath} fill="url(#mwSimArea)" />}

            {/* Baseline (Attend all) curve */}
            {basePath && (
              <path
                d={basePath}
                fill="none"
                stroke="var(--aw-safe)"
                strokeWidth="2"
                strokeDasharray="4 4"
              />
            )}

            {/* Simulated curve */}
            {simPath && (
              <path
                d={simPath}
                fill="none"
                stroke="var(--aw-accent)"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* Week nodes & labels */}
            {simulation.weeks.map((w, idx) => {
              const x = getX(idx);
              const y = getY(w.simulatedPct ?? defaultThreshold);
              return (
                <g key={w.weekIndex}>
                  <circle
                    cx={x}
                    cy={y}
                    r={w.isFullLeaveWeek ? 6 : 4.5}
                    fill={
                      w.isFullLeaveWeek
                        ? 'var(--aw-crit)'
                        : w.simulatedPct !== null && w.simulatedPct < defaultThreshold
                        ? 'var(--aw-crit)'
                        : 'var(--aw-accent)'
                    }
                    stroke="var(--aw-surface)"
                    strokeWidth="2"
                  />
                  <text
                    x={x}
                    y={chartH - 12}
                    textAnchor="middle"
                    fill="var(--aw-muted)"
                    fontSize="10"
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    W{w.weekIndex + 1}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="flex flex-wrap items-center gap-5 text-xs text-muted pt-1">
          <span className="inline-flex items-center gap-2">
            <span className="w-3 h-1 rounded-full bg-accent" />
            Simulated trajectory
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="w-3 h-0.5 border-t-2 border-dashed border-safe" />
            Attend all baseline
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="w-3 h-0.5 border-t-2 border-dashed border-crit" />
            Minimum target ({defaultThreshold}%)
          </span>
        </div>
      </div>

      {/* Interactive Week-by-Week Planner Grid */}
      <div className="space-y-3">
        <div className="flex items-end justify-between gap-2">
          <div>
            <h3 className="text-base font-bold font-display text-ink">
              Week-by-week skip controls
            </h3>
            <p className="text-xs text-muted">
              Fine-tune planned skips or toggle full leave weeks using your real weekly schedule.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {simulation.weeks.map((w) => {
            const maxSessions = w.scheduledSessions.length;
            const below = w.simulatedPct !== null && w.simulatedPct < defaultThreshold;
            const cardStyle = w.isFullLeaveWeek
              ? 'aw-tile-coral'
              : below
              ? 'aw-tile-amber'
              : 'aw-card-3d aw-card-3d-lift';

            return (
              <div key={w.weekIndex} className={`${cardStyle} p-4 flex flex-col justify-between gap-3`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold font-display text-ink">
                      Week {w.weekIndex + 1}
                    </div>
                    <div className="text-[11px] font-mono text-muted">
                      {w.startDate.slice(5)} to {w.endDate.slice(5)}
                    </div>
                  </div>
                  <div className="text-right">
                    <div
                      className={`text-base font-bold font-mono tabular-nums ${
                        below ? 'text-crit' : 'text-accent'
                      }`}
                    >
                      {formatPct(w.simulatedPct)}
                    </div>
                    <div className="text-[10px] text-muted font-mono">
                      {maxSessions} class{maxSessions === 1 ? '' : 'es'}
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted">Planned skips</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={w.plannedSkips <= 0 || w.isFullLeaveWeek}
                        onClick={() => adjustWeekSkips(w.weekIndex, -1, maxSessions)}
                        aria-label={`Decrease skips for week ${w.weekIndex + 1}`}
                        className="aw-btn-3d-secondary w-7 h-7 flex items-center justify-center disabled:opacity-40"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-7 text-center text-xs font-bold font-mono tabular-nums text-ink">
                        {w.plannedSkips}
                      </span>
                      <button
                        type="button"
                        disabled={w.plannedSkips >= maxSessions || w.isFullLeaveWeek}
                        onClick={() => adjustWeekSkips(w.weekIndex, 1, maxSessions)}
                        aria-label={`Increase skips for week ${w.weekIndex + 1}`}
                        className="aw-btn-3d-secondary w-7 h-7 flex items-center justify-center disabled:opacity-40"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={maxSessions === 0}
                    onClick={() => toggleLeaveWeek(w.weekIndex)}
                    className={`w-full py-1.5 text-xs font-semibold rounded-lg transition-all disabled:opacity-40 ${
                      w.isFullLeaveWeek
                        ? 'aw-btn-3d-crit'
                        : 'aw-btn-3d-secondary text-ink'
                    }`}
                  >
                    {w.isFullLeaveWeek ? 'Leave week active' : 'Mark full leave week'}
                  </button>
                </div>

                {w.holidayCount > 0 && (
                  <div className="text-[11px] font-medium text-safe">
                    {w.holidayCount} holiday{w.holidayCount === 1 ? '' : 's'} auto-excluded
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Next-Semester Budget Planner */}
      <div className="aw-card-3d p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 border-b border-rule pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-stamp" />
              <h3 className="text-base font-bold font-display text-ink">
                Next-semester skip budget planner
              </h3>
            </div>
            <p className="text-xs text-muted">
              Estimate your full-term attendance buffer before the next semester starts.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          <div className="lg:col-span-6 grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-ink mb-1">
                Semester length (weeks)
              </label>
              <input
                type="number"
                min={4}
                max={30}
                value={nextWeeks}
                onChange={(e) => setNextWeeks(Math.max(4, Math.min(30, Number(e.target.value) || 16)))}
                className="w-full px-3 py-2 aw-inset-track rounded-lg text-sm font-mono font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-accent/30"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink mb-1">
                Classes per week
              </label>
              <input
                type="number"
                min={1}
                max={60}
                value={classesPerWeek}
                onChange={(e) =>
                  setClassesPerWeek(Math.max(1, Math.min(60, Number(e.target.value) || 20)))
                }
                className="w-full px-3 py-2 aw-inset-track rounded-lg text-sm font-mono font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-accent/30"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink mb-1">
                Expected holiday days
              </label>
              <input
                type="number"
                min={0}
                max={60}
                value={holidayDays}
                onChange={(e) =>
                  setHolidayDays(Math.max(0, Math.min(60, Number(e.target.value) || 0)))
                }
                className="w-full px-3 py-2 aw-inset-track rounded-lg text-sm font-mono font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-accent/30"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-ink mb-1">
                Target attendance (%)
              </label>
              <input
                type="number"
                min={50}
                max={100}
                value={targetPct}
                onChange={(e) =>
                  setTargetPct(Math.max(50, Math.min(100, Number(e.target.value) || 75)))
                }
                className="w-full px-3 py-2 aw-inset-track rounded-lg text-sm font-mono font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-accent/30"
              />
            </div>
          </div>

          <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="aw-tile-cobalt p-4 space-y-1">
              <div className="text-[11px] font-semibold text-accent">Total classes</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-ink">
                {netNextTermClasses}
              </div>
              <div className="text-[11px] text-muted">After holidays</div>
            </div>
            <div className="aw-tile-emerald p-4 space-y-1">
              <div className="text-[11px] font-semibold text-safe">Must attend</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-ink">
                {minAttendNextTerm}
              </div>
              <div className="text-[11px] text-muted">For {targetPct}% target</div>
            </div>
            <div className="aw-tile-amber p-4 space-y-1">
              <div className="text-[11px] font-semibold text-warn">Safe skip budget</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-ink">
                {safeSkipBudgetNextTerm}
              </div>
              <div className="text-[11px] text-muted font-mono">
                ~{skipsPerWeekBudget.toFixed(1)}/week
              </div>
            </div>
          </div>
        </div>

        {/* Visual Split Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-mono tabular-nums">
            <span className="text-safe font-semibold">
              Required: {targetPct}% ({minAttendNextTerm} classes)
            </span>
            <span className="text-warn font-semibold">
              Flexible buffer: {(100 - targetPct).toFixed(0)}% ({safeSkipBudgetNextTerm} skips)
            </span>
          </div>
          <div className="h-3.5 aw-inset-track rounded-full overflow-hidden flex">
            <div
              className="h-full"
              style={{
                width: `${targetPct}%`,
                background: 'linear-gradient(90deg, #0e29de 0%, #4c6bff 100%)',
              }}
            />
            <div
              className="h-full"
              style={{
                width: `${Math.max(0, 100 - targetPct)}%`,
                background: 'linear-gradient(90deg, #fca709 0%, #855e3d 100%)',
              }}
            />
          </div>
        </div>
      </div>

      {/* Per-Subject Impact Table */}
      {simulation.subjects.length > 0 && (
        <div className="aw-card-3d overflow-hidden">
          <div className="px-5 py-4 border-b border-rule">
            <h3 className="text-sm font-bold font-display text-ink">
              Projected impact by course
            </h3>
            <p className="text-xs text-muted mt-0.5">
              Estimated standing after the {weekCount}-week simulation horizon.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-rule bg-subtle/80 text-muted">
                  <th className="py-2.5 px-4 font-semibold">Course</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Upcoming</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Est. skips</th>
                  <th className="py-2.5 px-3 font-semibold text-right">If attend all</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Simulated</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {simulation.subjects.map((sub) => (
                  <tr key={sub.subjectId} className="hover:bg-subtle/40 transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        <span
                          className="w-2.5 h-2.5 rounded-sm shrink-0"
                          style={{ backgroundColor: sub.subjectColor }}
                        />
                        <span className="font-semibold text-ink">{sub.subjectName}</span>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-muted">
                      {sub.scheduledInHorizon}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-ink">
                      {sub.estimatedSkips}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-safe font-semibold">
                      {formatPct(sub.baselineEndPct)}
                    </td>
                    <td
                      className={`py-3 px-3 text-right font-mono tabular-nums font-bold ${
                        sub.status === 'critical'
                          ? 'text-crit'
                          : sub.status === 'warning'
                          ? 'text-warn'
                          : 'text-accent'
                      }`}
                    >
                      {formatPct(sub.simulatedEndPct)}
                    </td>
                    <td className="py-3 px-4">
                      <RiskLabel status={sub.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
