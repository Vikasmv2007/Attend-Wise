import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarOff,
  CheckCircle2,
  Info,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/apiClient.ts';
import {
  EngineInput,
  getDayOfWeek,
  simulateAbsenceTrackerPlan,
  simulateDayAbsence,
  TrackerPlanDraftItem,
} from '../lib/attendanceEngine.ts';
import { PlannedAbsence, SubjectForecast } from '../types/attendwise.ts';
import { formatPct, RiskLabel } from './StatusText.tsx';
import { MultiWeekSimulator } from './MultiWeekSimulator.tsx';

interface ParsedAbsencePlanResponse {
  summary: string;
  entries: Array<{
    date: string;
    scope: 'full_day' | 'subject';
    subjectId: number | null;
    subjectName: string;
    reason: string;
  }>;
}

interface Props {
  engineInput: EngineInput;
  forecasts: SubjectForecast[];
  plannedAbsences: PlannedAbsence[];
  onSavePlannedAbsence: (payload: {
    date: string;
    subjectId: number | null;
    slotId: number | null;
    reason: string;
  }) => Promise<void>;
  onSavePlannedAbsencesBatch: (
    entries: Array<{
      date: string;
      subjectId: number | null;
      slotId: number | null;
      reason: string;
    }>
  ) => Promise<void>;
  onCancelPlannedAbsence: (id: number) => Promise<void>;
  onReactivatePlannedAbsence: (id: number) => Promise<void>;
  onDeletePlannedAbsence: (id: number) => Promise<void>;
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function makeDraftId(): string {
  return `draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function AbsencePlannerView({
  engineInput,
  forecasts,
  plannedAbsences,
  onSavePlannedAbsence,
  onSavePlannedAbsencesBatch,
  onCancelPlannedAbsence,
  onReactivatePlannedAbsence,
  onDeletePlannedAbsence,
}: Props) {
  const { getToken } = useAuth();
  const [mode, setMode] = useState<'multiweek' | 'typed' | 'full_day' | 'subject'>('multiweek');

  // Typed Absence Tracker state
  const [planPrompt, setPlanPrompt] = useState('');
  const [parsingPlan, setParsingPlan] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedSummary, setParsedSummary] = useState<string | null>(null);
  const [draftItems, setDraftItems] = useState<TrackerPlanDraftItem[]>([]);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [showAllSubjectsInTracker, setShowAllSubjectsInTracker] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort('cancelled');
    };
  }, []);

  // Full-Day Planner state
  const [targetDate, setTargetDate] = useState<string>(engineInput.referenceDate);
  const [dayReason, setDayReason] = useState('');

  // Subject-Wise Planner state
  const [selectedSubjectId, setSelectedSubjectId] = useState<number>(
    forecasts[0]?.subject.id || 0
  );
  const [hypotheticalMisses, setHypotheticalMisses] = useState<number>(1);
  const [subjectReason, setSubjectReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const runAction = async (fn: () => Promise<void>, fallbackMsg: string) => {
    setActionError(null);
    setBusy(true);
    try {
      await fn();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : fallbackMsg);
    } finally {
      setBusy(false);
    }
  };

  const daySimulation = useMemo(
    () => simulateDayAbsence(targetDate, engineInput),
    [targetDate, engineInput]
  );

  const selectedForecast = useMemo(
    () =>
      forecasts.find((f) => f.subject.id === selectedSubjectId) || forecasts[0] || null,
    [forecasts, selectedSubjectId]
  );

  const subjectSimResult = useMemo(() => {
    if (!selectedForecast) return null;
    const f = selectedForecast;
    const misses = Math.max(0, Math.min(hypotheticalMisses, Math.max(0, f.upcomingClassesCount)));
    const immediateConducted = f.conducted + misses;
    const immediatePct = immediateConducted > 0 ? (f.attended / immediateConducted) * 100 : null;
    const semesterAttended = Math.max(0, f.projectedAttended - misses);
    const semesterPct =
      f.projectedConducted > 0 ? (semesterAttended / f.projectedConducted) * 100 : immediatePct;
    const EPSILON = 1e-9;

    return {
      misses,
      immediatePct,
      semesterPct,
      violatesImmediate: immediatePct !== null && immediatePct + EPSILON < f.requiredPercentage,
      violatesSemester: semesterPct !== null && semesterPct + EPSILON < f.requiredPercentage,
    };
  }, [selectedForecast, hypotheticalMisses]);

  const trackerSimulation = useMemo(
    () => simulateAbsenceTrackerPlan(draftItems, engineInput),
    [draftItems, engineInput]
  );

  const subjectMap = new Map(forecasts.map((f) => [f.subject.id, f.subject]));

  const quickExamples = useMemo(() => {
    const firstSubj = forecasts[0]?.subject.name;
    return [
      'Take tomorrow off for personal work',
      'Plan 3 days full leave next Monday to Wednesday for a hackathon',
      firstSubj
        ? `Skip ${firstSubj} tomorrow and take this Friday off`
        : 'Skip classes this Friday afternoon for a medical appointment',
    ];
  }, [forecasts]);

  const handleGenerateTracker = async () => {
    const trimmed = planPrompt.trim();
    if (!trimmed) {
      setParseError('Type when and why you plan to be absent first.');
      return;
    }
    abortControllerRef.current?.abort('cancelled');
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort('timeout'), 120000);

    setParseError(null);
    setSaveSuccessMsg(null);
    setParsingPlan(true);

    try {
      const result = await apiRequest<ParsedAbsencePlanResponse>(
        '/api/parse-absence-plan',
        getToken,
        {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({
            text: trimmed,
            referenceDate: engineInput.referenceDate,
            workspaceContext: {
              semesterStartDate: engineInput.semesterStartDate,
              semesterEndDate: engineInput.semesterEndDate,
              workingDays: engineInput.workingDays,
              subjects: engineInput.subjects.map((s) => ({
                id: s.id,
                name: s.name,
                code: s.code,
              })),
            },
          }),
        }
      );

      setParsedSummary(result.summary || null);
      const nextItems: TrackerPlanDraftItem[] = (result.entries || []).map((entry) => ({
        id: makeDraftId(),
        date: entry.date,
        subjectId: entry.scope === 'subject' && entry.subjectId ? entry.subjectId : null,
        slotId: null,
        reason: entry.reason || '',
        included: true,
      }));
      setDraftItems(nextItems);
      if (nextItems.length === 0) {
        setParseError(
          result.summary ||
            'No specific leave dates could be identified. Include dates like "Dec 10 to Dec 12" or "tomorrow", or add a row manually.'
        );
      }
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        if (controller.signal.reason === 'cancelled') return;
        setParseError(
          'Request timed out while building your absence tracker. Please try again or add rows manually.'
        );
      } else {
        setParseError(
          err instanceof Error ? err.message : 'Unable to parse your absence plan.'
        );
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setParsingPlan(false);
    }
  };

  const handleAddManualDraftRow = () => {
    setSaveSuccessMsg(null);
    setParseError(null);
    setDraftItems((prev) => [
      ...prev,
      {
        id: makeDraftId(),
        date: engineInput.referenceDate,
        subjectId: null,
        slotId: null,
        reason: '',
        included: true,
      },
    ]);
  };

  const handleUpdateDraftItem = (
    id: string,
    patch: Partial<TrackerPlanDraftItem>
  ) => {
    setSaveSuccessMsg(null);
    setDraftItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  };

  const handleRemoveDraftItem = (id: string) => {
    setSaveSuccessMsg(null);
    setDraftItems((prev) => prev.filter((item) => item.id !== id));
  };

  const activeDraftRows = draftItems.filter(
    (item) => item.included && /^\d{4}-\d{2}-\d{2}$/.test(item.date)
  );

  const displayedSubjectImpacts = useMemo(() => {
    if (showAllSubjectsInTracker) return trackerSimulation.subjectImpacts;
    const relevant = trackerSimulation.subjectImpacts.filter(
      (s) => s.additionalMissedClasses > 0 || s.dropsBelowRequired
    );
    return relevant.length > 0 ? relevant : trackerSimulation.subjectImpacts;
  }, [trackerSimulation.subjectImpacts, showAllSubjectsInTracker]);

  const handleSaveTrackerPlan = () => {
    if (activeDraftRows.length === 0) return;
    runAction(async () => {
      await onSavePlannedAbsencesBatch(
        activeDraftRows.map((item) => ({
          date: item.date,
          subjectId: item.subjectId,
          slotId: item.slotId,
          reason: item.reason.trim(),
        }))
      );
      const savedCount = activeDraftRows.length;
      setSaveSuccessMsg(
        `Saved ${savedCount} planned absence ${savedCount === 1 ? 'entry' : 'entries'} to your Saved Planned Absences tracker.`
      );
    }, 'Failed to save absence tracker entries.');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink font-display tracking-tight">
            Absence Planner &amp; Next-Term Simulator
          </h1>
          <p className="text-xs text-muted mt-0.5">
            Plan multi-week leave scenarios, budget next semester skips, or run single-day simulations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 p-1.5 aw-inset-track rounded-xl self-start">
          <button
            type="button"
            onClick={() => setMode('multiweek')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
              mode === 'multiweek'
                ? 'aw-btn-3d'
                : 'text-muted hover:text-ink'
            }`}
          >
            Multi-Week &amp; Next Term
          </button>
          <button
            type="button"
            onClick={() => setMode('typed')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
              mode === 'typed'
                ? 'aw-btn-3d'
                : 'text-muted hover:text-ink'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Type Plan &amp; Tracker
          </button>
          <button
            type="button"
            onClick={() => setMode('full_day')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
              mode === 'full_day'
                ? 'aw-btn-3d'
                : 'text-muted hover:text-ink'
            }`}
          >
            Full-Day Planner
          </button>
          <button
            type="button"
            onClick={() => setMode('subject')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
              mode === 'subject'
                ? 'aw-btn-3d'
                : 'text-muted hover:text-ink'
            }`}
          >
            Subject-Wise
          </button>
        </div>
      </div>

      {/* Important Policy Clarity Notice */}
      <div className="aw-tile-cobalt px-4 py-3 flex items-start gap-3 text-xs text-ink">
        <Info className="w-4 h-4 text-accent mt-0.5 shrink-0" />
        <span>
          Planned absences update your future forecast only. They are never recorded as actual missed classes until the scheduled class occurs and attendance is confirmed.
        </span>
      </div>

      {actionError && (
        <div className="aw-tile-coral p-3 text-xs text-crit font-medium">
          {actionError}
        </div>
      )}

      {mode === 'multiweek' && (
        <MultiWeekSimulator
          engineInput={engineInput}
          onCommitLeaveWeekEntries={onSavePlannedAbsencesBatch}
        />
      )}

      {mode === 'typed' && (
        <div className="space-y-6">
          {/* Prompt Input Card */}
          <div className="aw-card-3d p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-ink font-display">
                  Type Your Absence Plan
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Describe dates, date ranges, or specific subjects you want to miss. AttendWise builds an editable absence tracker with live attendance impact.
                </p>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-muted shrink-0">
                Today: {engineInput.referenceDate}
              </span>
            </div>

            <div className="space-y-2.5">
              <textarea
                rows={3}
                value={planPrompt}
                onChange={(e) => setPlanPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    handleGenerateTracker();
                  }
                }}
                placeholder='e.g. "I want full-day leave from Dec 10 to Dec 12 for a hackathon" or "Skip Java Programming tomorrow morning for a dentist visit"'
                className="w-full px-3.5 py-2.5 aw-card-3d text-sm text-ink placeholder:text-muted/70 focus:outline-none focus:ring-2 focus:ring-accent/20 focus:border-accent resize-y"
              />

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-medium text-muted">Examples:</span>
                {quickExamples.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setPlanPrompt(ex)}
                    className="px-2.5 py-1 text-[11px] text-muted bg-subtle/80 hover:bg-subtle hover:text-ink border border-rule rounded-md transition-colors text-left"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>

            {parseError && (
              <div className="p-3 text-xs text-crit bg-crit-soft border border-crit/30 rounded-md flex items-center justify-between gap-3">
                <span>{parseError}</span>
                <button
                  type="button"
                  onClick={handleGenerateTracker}
                  disabled={parsingPlan}
                  className="px-2.5 py-1 text-[11px] font-medium text-crit bg-surface border border-crit/35 rounded-md hover:bg-crit-soft shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            {saveSuccessMsg && (
              <div className="p-3 text-xs text-safe bg-safe-soft border border-safe/30 rounded-md flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-safe shrink-0" />
                <span>{saveSuccessMsg}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={parsingPlan || !planPrompt.trim()}
                  onClick={handleGenerateTracker}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold aw-btn-3d transition-colors disabled:opacity-50"
                >
                  {parsingPlan ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Building Absence Tracker...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      Build Absence Tracker
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleAddManualDraftRow}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-surface border border-rule hover:bg-subtle rounded-md transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Row Manually
                </button>
              </div>

              <span className="text-[11px] text-muted hidden sm:inline">
                Ctrl / Cmd + Enter to build
              </span>
            </div>
          </div>

          {/* Generated Absence Tracker Workspace */}
          {draftItems.length > 0 && (
            <div className="aw-card-3d p-6 space-y-6">
              {/* Summary & Verdict Header */}
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-4 border-b border-rule">
                <div className="space-y-1">
                  <h2 className="text-base font-semibold text-ink font-display">
                    Absence Tracker Draft
                  </h2>
                  {parsedSummary && (
                    <p className="text-xs text-muted">{parsedSummary}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                  <div>
                    <span className="text-muted font-sans">Selected entries: </span>
                    <span className="font-semibold text-ink">{activeDraftRows.length}</span>
                  </div>
                  <div>
                    <span className="text-muted font-sans">Classes affected: </span>
                    <span className="font-semibold text-ink">
                      {trackerSimulation.totalAffectedClasses}
                    </span>
                  </div>
                </div>
              </div>

              {/* Overall Safety Verdict */}
              <div
                className={`p-4 rounded-md border flex items-start gap-3 text-xs ${
                  trackerSimulation.allSafe
                    ? 'bg-safe-soft border-safe/30 text-safe'
                    : 'bg-crit-soft border-crit/30 text-crit'
                }`}
              >
                {trackerSimulation.allSafe ? (
                  <CheckCircle2 className="w-4 h-4 text-safe mt-0.5 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-crit mt-0.5 shrink-0" />
                )}
                <div className="space-y-0.5">
                  <div className="font-semibold">
                    {trackerSimulation.allSafe
                      ? 'Safe Tracker Plan: All affected subjects remain at or above required attendance.'
                      : `Warning: This tracker plan pushes ${trackerSimulation.atRiskSubjectsCount} subject${
                          trackerSimulation.atRiskSubjectsCount === 1 ? '' : 's'
                        } below the required attendance threshold.`}
                  </div>
                  <p className="opacity-90">
                    Uncheck, edit dates, or switch any entry from Full Day to a Specific Subject below to compare live impact before saving.
                  </p>
                </div>
              </div>

              {/* Editable Tracker Rows */}
              <div className="overflow-x-auto border border-rule rounded-md">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-rule bg-subtle/80 text-muted">
                      <th className="py-2.5 px-3 font-medium w-10 text-center">Use</th>
                      <th className="py-2.5 px-3 font-medium">Date</th>
                      <th className="py-2.5 px-3 font-medium">Scope &amp; Subject</th>
                      <th className="py-2.5 px-3 font-medium">Reason</th>
                      <th className="py-2.5 px-3 font-medium">Schedule Check</th>
                      <th className="py-2.5 px-3 font-medium w-10 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule">
                    {draftItems.map((item) => {
                      const evalInfo = trackerSimulation.entryEvaluations[item.id];
                      const weekday = /^\d{4}-\d{2}-\d{2}$/.test(item.date)
                        ? WEEKDAY_SHORT[getDayOfWeek(item.date)]
                        : '—';

                      return (
                        <tr
                          key={item.id}
                          className={
                            item.included
                              ? 'bg-surface'
                              : 'bg-subtle/50 opacity-65'
                          }
                        >
                          <td className="py-2.5 px-3 text-center">
                            <input
                              type="checkbox"
                              checked={item.included}
                              onChange={(e) =>
                                handleUpdateDraftItem(item.id, { included: e.target.checked })
                              }
                              aria-label="Include row in absence tracker"
                              className="w-3.5 h-3.5 accent-[var(--aw-accent)] rounded"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-2">
                              <input
                                type="date"
                                value={item.date}
                                onChange={(e) =>
                                  handleUpdateDraftItem(item.id, { date: e.target.value })
                                }
                                className="px-2 py-1 aw-card-3d text-xs font-mono text-ink"
                              />
                              <span className="text-[11px] font-mono text-muted w-7">
                                {weekday}
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <select
                                value={item.subjectId === null ? 'full_day' : String(item.subjectId)}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  handleUpdateDraftItem(item.id, {
                                    subjectId: val === 'full_day' ? null : Number(val),
                                    slotId: null,
                                  });
                                }}
                                className="px-2.5 py-1 border border-rule rounded-md text-xs bg-surface text-ink max-w-[210px]"
                              >
                                <option value="full_day">Full Day (All Classes)</option>
                                {forecasts.map((f) => (
                                  <option key={f.subject.id} value={f.subject.id}>
                                    {f.subject.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <input
                              type="text"
                              value={item.reason}
                              onChange={(e) =>
                                handleUpdateDraftItem(item.id, { reason: e.target.value })
                              }
                              placeholder="Optional reason"
                              className="w-full min-w-[140px] px-2.5 py-1 aw-card-3d text-xs text-ink placeholder:text-muted/70"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            {!evalInfo ? (
                              <span className="text-muted">Invalid date</span>
                            ) : evalInfo.isPastDate ? (
                              <span className="text-warn font-medium">
                                Past date (does not affect upcoming forecast)
                              </span>
                            ) : evalInfo.isHoliday ? (
                              <span className="text-muted">
                                Holiday{evalInfo.holidayTitle ? ` (${evalInfo.holidayTitle})` : ''} · 0 classes
                              </span>
                            ) : evalInfo.affectedSessions.length === 0 ? (
                              <span className="text-muted">
                                {evalInfo.isWorkingDay ? '0 matching classes' : 'Non-working day · 0 classes'}
                              </span>
                            ) : (
                              <div className="space-y-0.5">
                                <div className="font-medium text-ink font-mono tabular-nums">
                                  {evalInfo.affectedSessions.length} class
                                  {evalInfo.affectedSessions.length === 1 ? '' : 'es'}
                                  {evalInfo.newlyImpactedCount < evalInfo.affectedSessions.length
                                    ? ` (${evalInfo.alreadyPlannedCount} already planned)`
                                    : ''}
                                </div>
                                <div className="text-[11px] text-muted truncate max-w-[230px]">
                                  {Array.from(
                                    new Set(evalInfo.affectedSessions.map((s) => s.subjectName))
                                  ).join(', ')}
                                </div>
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleRemoveDraftItem(item.id)}
                              aria-label="Remove tracker row"
                              className="p-1 text-muted hover:text-crit"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Combined Subject Attendance Impact */}
              {trackerSimulation.subjectImpacts.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-ink">
                        Projected Attendance Impact Across Plan
                      </h3>
                      <p className="text-[11px] text-muted">
                        Cumulative semester-end projection if active tracker rows are missed.
                      </p>
                    </div>
                    {trackerSimulation.subjectImpacts.length > displayedSubjectImpacts.length && (
                      <button
                        type="button"
                        onClick={() => setShowAllSubjectsInTracker(true)}
                        className="text-xs font-medium text-accent hover:underline"
                      >
                        Show all {trackerSimulation.subjectImpacts.length} subjects
                      </button>
                    )}
                    {showAllSubjectsInTracker &&
                      trackerSimulation.subjectImpacts.some(
                        (s) => s.additionalMissedClasses === 0 && !s.dropsBelowRequired
                      ) && (
                        <button
                          type="button"
                          onClick={() => setShowAllSubjectsInTracker(false)}
                          className="text-xs font-medium text-muted hover:underline"
                        >
                          Show affected only
                        </button>
                      )}
                  </div>

                  <div className="overflow-x-auto border border-rule rounded-md">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-rule bg-subtle/80 text-muted">
                          <th className="py-2.5 px-4 font-medium">Subject</th>
                          <th className="py-2.5 px-3 font-medium text-right">Current %</th>
                          <th className="py-2.5 px-3 font-medium text-right">Plan Skips</th>
                          <th className="py-2.5 px-3 font-medium text-right">
                            Sem end (before to with plan)
                          </th>
                          <th className="py-2.5 px-3 font-medium text-right">Safe Margin</th>
                          <th className="py-2.5 px-4 font-medium">Projected Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-rule">
                        {displayedSubjectImpacts.map((imp) => (
                          <tr
                            key={imp.subjectId}
                            className={
                              imp.additionalMissedClasses > 0
                                ? 'bg-accent-soft/60'
                                : 'hover:bg-subtle/60'
                            }
                          >
                            <td className="py-3 px-4">
                              <div className="font-semibold text-ink">{imp.subjectName}</div>
                              <div className="text-[11px] text-muted">
                                Req {imp.requiredPercentage}% · {imp.currentAttended}/{imp.currentConducted} attended
                              </div>
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums text-ink">
                              {formatPct(imp.currentPercentage)}
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-ink">
                              {imp.additionalMissedClasses > 0 ? `+${imp.additionalMissedClasses}` : '0'}
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums">
                              <span className="text-muted">
                                {formatPct(imp.projectedBeforePct)}
                              </span>{' '}
                              <span className="text-muted">to</span>{' '}
                              <span
                                className={`font-semibold ${
                                  imp.dropsBelowRequired
                                    ? 'text-crit'
                                    : 'text-safe'
                                }`}
                              >
                                {formatPct(imp.projectedAfterPct)}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums text-ink">
                              {imp.dropsBelowRequired ? (
                                <span className="text-crit">
                                  {imp.classesNeededToRecoverAfter !== null
                                    ? `Need +${imp.classesNeededToRecoverAfter}`
                                    : 'Unrecoverable'}
                                </span>
                              ) : (
                                <span>{imp.remainingSafeSkipsAfter} skips left</span>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              <RiskLabel status={imp.afterProjectedStatus} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Save Footer */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-rule">
                <button
                  type="button"
                  onClick={() => {
                    setDraftItems([]);
                    setParsedSummary(null);
                    setSaveSuccessMsg(null);
                    setParseError(null);
                  }}
                  className="px-3.5 py-2 text-xs font-medium text-muted hover:text-ink hover:bg-subtle rounded-md transition-colors"
                >
                  Clear Draft
                </button>

                <button
                  type="button"
                  disabled={busy || activeDraftRows.length === 0}
                  onClick={handleSaveTrackerPlan}
                  className="px-4 py-2 text-xs font-semibold aw-btn-3d transition-colors disabled:opacity-50"
                >
                  {busy
                    ? 'Saving...'
                    : `Save ${activeDraftRows.length} ${
                        activeDraftRows.length === 1 ? 'Entry' : 'Entries'
                      } to Absence Tracker`}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {mode === 'full_day' && (
        <div className="aw-card-3d p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-rule">
            <div className="flex flex-wrap items-end gap-4">
              <div>
                <label className="block text-xs font-medium text-ink mb-1.5">
                  Select Date to Simulate Full-Day Absence
                </label>
                <input
                  type="date"
                  value={targetDate}
                  onChange={(e) => setTargetDate(e.target.value)}
                  className="px-3 py-2 aw-card-3d text-xs font-mono text-ink"
                />
              </div>
              <div className="min-w-[220px]">
                <label className="block text-xs font-medium text-ink mb-1.5">
                  Reason (Optional)
                </label>
                <input
                  type="text"
                  value={dayReason}
                  onChange={(e) => setDayReason(e.target.value)}
                  placeholder="e.g. Hackathon / Medical / Family event"
                  className="w-full px-3 py-2 bg-surface border border-rule text-ink placeholder:text-muted/70 rounded-md text-xs"
                />
              </div>
            </div>

            {daySimulation.scheduledClasses.length > 0 && !daySimulation.isHoliday && (
              <div className="flex items-center gap-2 shrink-0">
                {daySimulation.hasFullDayPlannedAbsence && daySimulation.fullDayPlannedAbsenceId ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        () => onCancelPlannedAbsence(daySimulation.fullDayPlannedAbsenceId!),
                        'Failed to cancel planned absence.'
                      )
                    }
                    className="px-4 py-2 text-xs font-medium text-crit bg-crit-soft border border-crit/30 hover:bg-crit-soft rounded-md whitespace-nowrap disabled:opacity-50"
                  >
                    Cancel Planned Absence for {targetDate}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(async () => {
                        await onSavePlannedAbsence({
                          date: targetDate,
                          subjectId: null,
                          slotId: null,
                          reason: dayReason.trim(),
                        });
                        setDayReason('');
                      }, 'Failed to save planned absence.')
                    }
                    className="px-4 py-2 text-xs font-medium aw-btn-3d whitespace-nowrap disabled:opacity-50"
                  >
                    Save Full-Day Planned Absence
                  </button>
                )}
              </div>
            )}
          </div>

          {daySimulation.isHoliday ? (
            <div className="p-5 rounded-md bg-subtle/70 border border-rule text-xs text-ink">
              <span className="font-semibold text-ink">{daySimulation.holidayTitle || 'Holiday'}</span> — No regular classes are scheduled on {targetDate}, so no attendance impact occurs.
            </div>
          ) : daySimulation.scheduledClasses.length === 0 ? (
            daySimulation.isWorkingDay ? (
              <div className="p-5 rounded-md bg-warn-soft border border-warn/35 text-xs text-warn flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">
                    No college classes configured for {targetDate} (working weekday).
                  </div>
                  <p className="mt-0.5 opacity-90">
                    Do not assume this day is free — if your college holds classes on this weekday, add them in Attendance &amp; Timetable first so skipping does not risk 0% attendance.
                  </p>
                </div>
              </div>
            ) : (
              <div className="p-5 rounded-md bg-subtle/70 border border-rule text-xs text-muted">
                No classes are scheduled on {targetDate} (non-working day). You are free on this date with zero attendance impact.
              </div>
            )
          ) : (
            <div className="space-y-4">
              <div
                className={`p-4 rounded-md border flex items-start gap-3 ${
                  daySimulation.hasAnyAtRisk
                    ? 'bg-crit-soft border-crit/30 text-crit'
                    : 'bg-safe-soft border-safe/30 text-safe'
                }`}
              >
                {daySimulation.hasAnyAtRisk ? (
                  <AlertTriangle className="w-4 h-4 text-crit mt-0.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-safe mt-0.5 shrink-0" />
                )}
                <div className="text-xs space-y-1">
                  <div className="font-semibold">
                    {daySimulation.hasAnyAtRisk
                      ? 'Warning: Missing this day places one or more subjects below institutional requirements.'
                      : 'Attendance-Safe Day: Missing all scheduled classes on this date keeps every subject above its minimum threshold.'}
                  </div>
                  <p className="opacity-90">
                    {daySimulation.scheduledClasses.length} class
                    {daySimulation.scheduledClasses.length === 1 ? '' : 'es'} scheduled:{' '}
                    {daySimulation.scheduledClasses
                      .map((c) => `${c.subjectName} (${c.startTime}–${c.endTime})`)
                      .join(', ')}
                    .
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto border border-rule rounded-md">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-rule bg-subtle/80 text-muted">
                      <th className="py-2.5 px-4 font-medium">Subject</th>
                      <th className="py-2.5 px-3 font-medium text-right">Classes</th>
                      <th className="py-2.5 px-3 font-medium text-right">Current %</th>
                      <th className="py-2.5 px-3 font-medium text-right">If Missed Today</th>
                      <th className="py-2.5 px-3 font-medium text-right">Sem End (Attend vs Miss)</th>
                      <th className="py-2.5 px-4 font-medium">Risk Assessment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule">
                    {daySimulation.subjectImpacts.map((imp) => (
                      <tr key={imp.subjectId} className="hover:bg-subtle/60">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-ink">{imp.subjectName}</div>
                          <div className="text-[11px] text-muted">
                            Req {imp.requiredPercentage}%
                            {imp.alreadyPlannedAbsent ? ' · Already planned' : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-ink">
                          {imp.sessionsOnDay}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-ink">
                          {formatPct(imp.currentPercentage)}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono tabular-nums font-semibold ${
                            imp.keepsAboveRequiredImmediate
                              ? 'text-safe'
                              : 'text-crit'
                          }`}
                        >
                          {imp.immediateIfMissedPct.toFixed(2)}%
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-ink">
                          {imp.projectedIfAttendedPct.toFixed(1)}% <span className="text-muted">to</span>{' '}
                          <span
                            className={
                              imp.keepsAboveRequiredSemester
                                ? 'text-safe'
                                : 'text-crit font-semibold'
                            }
                          >
                            {imp.projectedIfAbsentPct.toFixed(1)}%
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <RiskLabel status={imp.riskStatus} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {mode === 'subject' && (
        <div className="aw-card-3d p-6 space-y-5">
          {!selectedForecast ? (
            <p className="text-xs text-muted">Add subjects first to run subject-wise forecasts.</p>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end pb-4 border-b border-rule">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1.5">
                    Select Subject
                  </label>
                  <select
                    value={selectedForecast.subject.id}
                    onChange={(e) => setSelectedSubjectId(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-rule rounded-md text-xs bg-surface text-ink"
                  >
                    {forecasts.map((f) => (
                      <option key={f.subject.id} value={f.subject.id}>
                        {f.subject.name} ({formatPct(f.currentPercentage)})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-ink mb-1.5">
                    Simulate Missing Next{' '}
                    <span className="font-mono font-bold text-ink">{subjectSimResult?.misses ?? 0}</span>{' '}
                    Class(es)
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, Math.min(15, selectedForecast.upcomingClassesCount))}
                    disabled={selectedForecast.upcomingClassesCount === 0}
                    value={Math.min(hypotheticalMisses, Math.max(0, selectedForecast.upcomingClassesCount))}
                    onChange={(e) => setHypotheticalMisses(Number(e.target.value))}
                    className="w-full accent-[var(--aw-accent)] disabled:opacity-40"
                  />
                </div>

                {selectedForecast.nextScheduledSession && (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={subjectReason}
                      onChange={(e) => setSubjectReason(e.target.value)}
                      placeholder="Reason for next class absence"
                      className="flex-1 px-3 py-2 bg-surface border border-rule text-ink placeholder:text-muted/70 rounded-md text-xs"
                    />
                    <button
                      type="button"
                      disabled={busy || selectedForecast.nextScheduledSession.isPlannedAbsent}
                      onClick={() =>
                        runAction(async () => {
                          await onSavePlannedAbsence({
                            date: selectedForecast.nextScheduledSession!.date,
                            subjectId: selectedForecast.subject.id,
                            slotId: selectedForecast.nextScheduledSession!.slotId,
                            reason: subjectReason.trim(),
                          });
                          setSubjectReason('');
                        }, 'Failed to save planned absence.')
                      }
                      className="px-3.5 py-2 text-xs font-medium aw-btn-3d whitespace-nowrap disabled:opacity-50"
                    >
                      {selectedForecast.nextScheduledSession.isPlannedAbsent
                        ? 'Already Planned'
                        : 'Plan Next Class'}
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="p-4 rounded-md border border-rule bg-subtle/60">
                  <div className="text-xs text-muted">Current Attendance</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-ink mt-1">
                    {formatPct(selectedForecast.currentPercentage)}
                  </div>
                  <div className="text-[11px] text-muted font-mono mt-1">
                    {selectedForecast.attended}/{selectedForecast.conducted} (Min{' '}
                    {selectedForecast.requiredPercentage}%)
                  </div>
                </div>

                <div className="p-4 rounded-md border border-rule bg-subtle/60">
                  <div className="text-xs text-muted">Upcoming Scheduled</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-ink mt-1">
                    {selectedForecast.upcomingClassesCount}
                  </div>
                  <div className="text-[11px] text-muted font-mono mt-1">
                    {selectedForecast.plannedAbsencesCount} already planned absent
                  </div>
                </div>

                <div className="p-4 rounded-md border border-rule bg-subtle/60">
                  <div className="text-xs text-muted">Max Missable (Semester)</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-ink mt-1">
                    {selectedForecast.maxAdditionalMissableSemester}
                  </div>
                  <div className="text-[11px] text-muted font-mono mt-1">
                    {selectedForecast.safeConsecutiveSkipsNow} consecutive right now
                  </div>
                </div>

                <div className="p-4 rounded-md border border-rule bg-subtle/60">
                  <div className="text-xs text-muted">If Missing {subjectSimResult?.misses} Class(es)</div>
                  <div
                    className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
                      subjectSimResult?.violatesImmediate
                        ? 'text-crit'
                        : 'text-safe'
                    }`}
                  >
                    {formatPct(subjectSimResult?.immediatePct ?? null)}
                  </div>
                  <div className="text-[11px] text-muted font-mono mt-1">
                    Sem. End Proj: {formatPct(subjectSimResult?.semesterPct ?? null)}
                  </div>
                </div>
              </div>

              <div
                className={`p-4 rounded-md border flex items-start gap-3 text-xs ${
                  selectedForecast.wouldNextClassViolateCurrent
                    ? 'bg-crit-soft border-crit/30 text-crit'
                    : 'bg-safe-soft border-safe/30 text-safe'
                }`}
              >
                {selectedForecast.wouldNextClassViolateCurrent ? (
                  <XCircle className="w-4 h-4 text-crit mt-0.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-safe mt-0.5 shrink-0" />
                )}
                <div>
                  <span className="font-semibold">
                    {selectedForecast.wouldNextClassViolateCurrent
                      ? `Missing the next ${selectedForecast.subject.name} class will drop your attendance below ${selectedForecast.requiredPercentage}%.`
                      : `Missing the next ${selectedForecast.subject.name} class keeps your running attendance at or above ${selectedForecast.requiredPercentage}%.`}
                  </span>{' '}
                  {selectedForecast.nextScheduledSession
                    ? `Next session is on ${selectedForecast.nextScheduledSession.date} (${selectedForecast.nextScheduledSession.startTime}–${selectedForecast.nextScheduledSession.endTime}).`
                    : 'No upcoming scheduled sessions remaining in semester.'}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Saved Planned Absences List */}
      <div className="aw-card-3d overflow-hidden">
        <div className="px-5 py-4 border-b border-rule flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink">Saved Planned Absences</h2>
            <p className="text-xs text-muted">
              Active planned absences factor into projections and can be cancelled at any time.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-muted">
            {plannedAbsences.filter((p) => p.status === 'active').length} active
          </span>
        </div>

        {plannedAbsences.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted">
            <CalendarOff className="w-5 h-5 text-muted/60 mx-auto mb-1.5" />
            No planned absences saved yet.
          </div>
        ) : (
          <div className="divide-y divide-rule">
            {plannedAbsences.map((pa) => (
              <div
                key={pa.id}
                className="px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs hover:bg-subtle/60 transition-colors"
              >
                <div>
                  <div className="font-semibold text-ink">
                    <span className="font-mono tabular-nums">{pa.date}</span> ·{' '}
                    {pa.subjectId
                      ? subjectMap.get(pa.subjectId)?.name || 'Subject'
                      : 'Full-Day Planned Absence'}
                  </div>
                  <div className="text-muted mt-0.5">
                    Status: <span className="capitalize font-medium text-ink">{pa.status}</span>
                    {pa.reason ? ` · ${pa.reason}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {pa.status === 'active' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runAction(() => onCancelPlannedAbsence(pa.id), 'Failed to cancel planned absence.')
                      }
                      className="px-3 py-1.5 text-xs font-medium text-warn bg-warn-soft border border-warn/30 hover:bg-warn-soft rounded-md disabled:opacity-50"
                    >
                      Cancel Plan
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => onReactivatePlannedAbsence(pa.id),
                          'Failed to reactivate planned absence.'
                        )
                      }
                      className="px-3 py-1.5 text-xs font-medium text-accent bg-accent-soft border border-accent/30 hover:bg-accent-soft rounded-md disabled:opacity-50"
                    >
                      Reactivate
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(() => onDeletePlannedAbsence(pa.id), 'Failed to delete planned absence.')
                    }
                    aria-label="Delete planned absence"
                    className="p-1.5 text-muted hover:text-crit disabled:opacity-40"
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
  );
}
