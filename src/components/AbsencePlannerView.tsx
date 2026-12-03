import { useMemo, useState } from 'react';
import { AlertTriangle, CalendarOff, CheckCircle2, Info, Trash2, XCircle } from 'lucide-react';
import {
  EngineInput,
  simulateDayAbsence,
} from '../lib/attendanceEngine.ts';
import { PlannedAbsence, SubjectForecast } from '../types/attendwise.ts';
import { formatPct, RiskLabel } from './StatusText.tsx';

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
  onCancelPlannedAbsence: (id: number) => Promise<void>;
  onReactivatePlannedAbsence: (id: number) => Promise<void>;
  onDeletePlannedAbsence: (id: number) => Promise<void>;
}

export function AbsencePlannerView({
  engineInput,
  forecasts,
  plannedAbsences,
  onSavePlannedAbsence,
  onCancelPlannedAbsence,
  onReactivatePlannedAbsence,
  onDeletePlannedAbsence,
}: Props) {
  const [mode, setMode] = useState<'full_day' | 'subject'>('full_day');
  const [targetDate, setTargetDate] = useState<string>(engineInput.referenceDate);
  const [dayReason, setDayReason] = useState('');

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
    const misses = Math.min(hypotheticalMisses, Math.max(0, f.upcomingClassesCount));
    const immediateConducted = f.conducted + misses;
    const immediatePct = immediateConducted > 0 ? (f.attended / immediateConducted) * 100 : null;
    const semesterAttended = Math.max(0, f.projectedAttended - misses);
    const semesterPct =
      f.projectedConducted > 0 ? (semesterAttended / f.projectedConducted) * 100 : immediatePct;

    return {
      misses,
      immediatePct,
      semesterPct,
      violatesImmediate: immediatePct !== null && immediatePct < f.requiredPercentage,
      violatesSemester: semesterPct !== null && semesterPct < f.requiredPercentage,
    };
  }, [selectedForecast, hypotheticalMisses]);

  const subjectMap = new Map(forecasts.map((f) => [f.subject.id, f.subject]));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Smart Absence Calculator</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Forecast attendance impact across upcoming classes, holidays, and institutional rules before planning time off.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setMode('full_day')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'full_day'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Full-Day Absence Planner
          </button>
          <button
            type="button"
            onClick={() => setMode('subject')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'subject'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Subject-Wise Planner
          </button>
        </div>
      </div>

      {/* Important Policy Clarity Notice */}
      <div className="bg-slate-100/80 border border-slate-200 rounded-xl px-4 py-3 flex items-start gap-3 text-xs text-slate-700">
        <Info className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
        <span>
          Planned absences update your future forecast only. They are never recorded as actual missed classes until the scheduled class occurs and attendance is confirmed.
        </span>
      </div>

      {actionError && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {actionError}
        </div>
      )}

      {mode === 'full_day' && (
        <div className="bg-white border border-slate-200/90 rounded-xl p-6 space-y-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-slate-100">
            <div className="flex flex-wrap items-end gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Select Date to Simulate Full-Day Absence
                </label>
                <input
                  type="date"
                  value={targetDate}
                  onChange={(e) => setTargetDate(e.target.value)}
                  className="px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono text-slate-900"
                />
              </div>
              <div className="min-w-[220px]">
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Reason (Optional)
                </label>
                <input
                  type="text"
                  value={dayReason}
                  onChange={(e) => setDayReason(e.target.value)}
                  placeholder="e.g. Hackathon / Medical / Family event"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs"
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
                    className="px-4 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-lg whitespace-nowrap disabled:opacity-50"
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
                    className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap disabled:opacity-50"
                  >
                    Save Full-Day Planned Absence
                  </button>
                )}
              </div>
            )}
          </div>

          {daySimulation.isHoliday ? (
            <div className="p-5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
              <span className="font-semibold">{daySimulation.holidayTitle || 'Holiday'}</span> — No regular classes are scheduled on {targetDate}, so no attendance impact occurs.
            </div>
          ) : daySimulation.scheduledClasses.length === 0 ? (
            <div className="p-5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
              No classes are scheduled on {targetDate}. You are free on this date with zero attendance impact.
            </div>
          ) : (
            <div className="space-y-4">
              <div
                className={`p-4 rounded-lg border flex items-start gap-3 ${
                  daySimulation.hasAnyAtRisk
                    ? 'bg-red-50/70 border-red-200 text-red-900'
                    : 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                }`}
              >
                {daySimulation.hasAnyAtRisk ? (
                  <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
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

              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="py-2.5 px-4 font-medium">Subject</th>
                      <th className="py-2.5 px-3 font-medium text-right">Classes</th>
                      <th className="py-2.5 px-3 font-medium text-right">Current %</th>
                      <th className="py-2.5 px-3 font-medium text-right">If Missed Today</th>
                      <th className="py-2.5 px-3 font-medium text-right">Sem End (Attend vs Miss)</th>
                      <th className="py-2.5 px-4 font-medium">Risk Assessment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {daySimulation.subjectImpacts.map((imp) => (
                      <tr key={imp.subjectId} className="hover:bg-slate-50/60">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{imp.subjectName}</div>
                          <div className="text-[11px] text-slate-500">
                            Req {imp.requiredPercentage}%
                            {imp.alreadyPlannedAbsent ? ' · Already planned' : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {imp.sessionsOnDay}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {formatPct(imp.currentPercentage)}
                        </td>
                        <td
                          className={`py-3 px-3 text-right font-mono tabular-nums font-semibold ${
                            imp.keepsAboveRequiredImmediate ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {imp.immediateIfMissedPct.toFixed(2)}%
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                          {imp.projectedIfAttendedPct.toFixed(1)}% &rarr;{' '}
                          <span
                            className={
                              imp.keepsAboveRequiredSemester ? 'text-emerald-700' : 'text-red-700 font-semibold'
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
        <div className="bg-white border border-slate-200/90 rounded-xl p-6 space-y-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          {!selectedForecast ? (
            <p className="text-xs text-slate-500">Add subjects first to run subject-wise forecasts.</p>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end pb-4 border-b border-slate-100">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Select Subject
                  </label>
                  <select
                    value={selectedForecast.subject.id}
                    onChange={(e) => setSelectedSubjectId(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs bg-white"
                  >
                    {forecasts.map((f) => (
                      <option key={f.subject.id} value={f.subject.id}>
                        {f.subject.name} ({formatPct(f.currentPercentage)})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Simulate Missing Next{' '}
                    <span className="font-mono font-bold">{subjectSimResult?.misses ?? 0}</span>{' '}
                    Class(es)
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, Math.min(15, selectedForecast.upcomingClassesCount))}
                    disabled={selectedForecast.upcomingClassesCount === 0}
                    value={Math.min(hypotheticalMisses, Math.max(0, selectedForecast.upcomingClassesCount))}
                    onChange={(e) => setHypotheticalMisses(Number(e.target.value))}
                    className="w-full accent-blue-600 disabled:opacity-40"
                  />
                </div>

                {selectedForecast.nextScheduledSession && (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={subjectReason}
                      onChange={(e) => setSubjectReason(e.target.value)}
                      placeholder="Reason for next class absence"
                      className="flex-1 px-3 py-2 border border-slate-200 rounded-lg text-xs"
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
                      className="px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap disabled:opacity-50"
                    >
                      {selectedForecast.nextScheduledSession.isPlannedAbsent
                        ? 'Already Planned'
                        : 'Plan Next Class'}
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/50">
                  <div className="text-xs text-slate-500">Current Attendance</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                    {formatPct(selectedForecast.currentPercentage)}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono mt-1">
                    {selectedForecast.attended}/{selectedForecast.conducted} (Min{' '}
                    {selectedForecast.requiredPercentage}%)
                  </div>
                </div>

                <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/50">
                  <div className="text-xs text-slate-500">Upcoming Scheduled</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                    {selectedForecast.upcomingClassesCount}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono mt-1">
                    {selectedForecast.plannedAbsencesCount} already planned absent
                  </div>
                </div>

                <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/50">
                  <div className="text-xs text-slate-500">Max Missable (Semester)</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                    {selectedForecast.maxAdditionalMissableSemester}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono mt-1">
                    {selectedForecast.safeConsecutiveSkipsNow} consecutive right now
                  </div>
                </div>

                <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/50">
                  <div className="text-xs text-slate-500">If Missing {subjectSimResult?.misses} Class(es)</div>
                  <div
                    className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
                      subjectSimResult?.violatesImmediate ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    {formatPct(subjectSimResult?.immediatePct ?? null)}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono mt-1">
                    Sem. End Proj: {formatPct(subjectSimResult?.semesterPct ?? null)}
                  </div>
                </div>
              </div>

              <div
                className={`p-4 rounded-lg border flex items-start gap-3 text-xs ${
                  selectedForecast.wouldNextClassViolateCurrent
                    ? 'bg-red-50 border-red-200 text-red-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                }`}
              >
                {selectedForecast.wouldNextClassViolateCurrent ? (
                  <XCircle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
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
      <div className="bg-white border border-slate-200/90 rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Saved Planned Absences</h2>
            <p className="text-xs text-slate-500">
              Active planned absences factor into projections and can be cancelled at any time.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">
            {plannedAbsences.filter((p) => p.status === 'active').length} active
          </span>
        </div>

        {plannedAbsences.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            <CalendarOff className="w-5 h-5 text-slate-300 mx-auto mb-1.5" />
            No planned absences saved yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {plannedAbsences.map((pa) => (
              <div
                key={pa.id}
                className="px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs"
              >
                <div>
                  <div className="font-semibold text-slate-900">
                    <span className="font-mono tabular-nums">{pa.date}</span> ·{' '}
                    {pa.subjectId
                      ? subjectMap.get(pa.subjectId)?.name || 'Subject'
                      : 'Full-Day Planned Absence'}
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Status: <span className="capitalize font-medium">{pa.status}</span>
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
                      className="px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg disabled:opacity-50"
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
                      className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg disabled:opacity-50"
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
                    className="p-1.5 text-slate-400 hover:text-red-600 disabled:opacity-40"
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
