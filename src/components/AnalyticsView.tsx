import { useMemo } from 'react';
import { AttendanceRecord, SubjectForecast } from '../types/attendwise.ts';
import { formatPct } from './StatusText.tsx';

interface Props {
  forecasts: SubjectForecast[];
  attendanceRecords: AttendanceRecord[];
  defaultMinAttendance: number;
}

export function AnalyticsView({
  forecasts,
  attendanceRecords,
  defaultMinAttendance,
}: Props) {
  const monthlyStats = useMemo(() => {
    const map = new Map<string, { attended: number; missed: number }>();
    for (const r of attendanceRecords) {
      if (r.status !== 'attended' && r.status !== 'missed') continue;
      const month = r.date.slice(0, 7);
      const curr = map.get(month) || { attended: 0, missed: 0 };
      if (r.status === 'attended') curr.attended++;
      else curr.missed++;
      map.set(month, curr);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, counts]) => {
        const total = counts.attended + counts.missed;
        return {
          month,
          attended: counts.attended,
          missed: counts.missed,
          total,
          pct: total > 0 ? (counts.attended / total) * 100 : 0,
        };
      });
  }, [attendanceRecords]);

  const progressCurve = useMemo(() => {
    const sorted = [...attendanceRecords]
      .filter((r) => r.status === 'attended' || r.status === 'missed')
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));

    let baselineConducted = 0;
    let baselineAttended = 0;
    for (const f of forecasts) {
      const recCount = sorted.filter((r) => r.subjectId === f.subject.id).length;
      const recAtt = sorted.filter(
        (r) => r.subjectId === f.subject.id && r.status === 'attended'
      ).length;
      baselineConducted += Math.max(0, f.conducted - recCount);
      baselineAttended += Math.max(0, f.attended - recAtt);
    }

    const points: Array<{ label: string; pct: number }> = [];
    let cumCond = baselineConducted;
    let cumAtt = baselineAttended;
    if (cumCond > 0) {
      points.push({ label: 'Baseline', pct: (cumAtt / cumCond) * 100 });
    }
    for (const rec of sorted) {
      cumCond++;
      if (rec.status === 'attended') cumAtt++;
      points.push({ label: rec.date.slice(5), pct: (cumAtt / cumCond) * 100 });
    }
    return points.slice(-20);
  }, [attendanceRecords, forecasts]);

  const svgWidth = 520;
  const svgHeight = 200;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Attendance Analytics &amp; Trends</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Visual comparisons across subjects, monthly logs, cumulative progress, and projected semester-end standing.
        </p>
      </div>

      {forecasts.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
          Add subjects and attendance records to generate visual analytics.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Chart 1: Subject-wise Attendance Comparison */}
          <div className="bg-white border border-slate-200/90 rounded-xl p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  01. Subject-Wise Attendance Comparison
                </h2>
                <p className="text-xs text-slate-500">
                  Current percentage vs. subject minimum threshold
                </p>
              </div>
              <span className="text-[11px] font-mono text-slate-500">
                Target {defaultMinAttendance}%
              </span>
            </div>

            <div className="space-y-3 pt-1">
              {forecasts.map((f) => {
                const pct = f.currentPercentage ?? 0;
                const barColor =
                  f.status === 'critical'
                    ? '#DC2626'
                    : f.status === 'warning'
                    ? '#D97706'
                    : f.status === 'safe'
                    ? '#16A34A'
                    : '#94A3B8';
                return (
                  <div key={f.subject.id} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800 truncate pr-2">
                        {f.subject.name}
                      </span>
                      <span className="font-mono tabular-nums text-slate-700 shrink-0">
                        {formatPct(f.currentPercentage)} ({f.attended}/{f.conducted})
                      </span>
                    </div>
                    <div className="relative h-3 bg-slate-100 rounded overflow-hidden">
                      <div
                        className="h-full rounded transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(0, pct))}%`,
                          backgroundColor: barColor,
                        }}
                      />
                      <div
                        className="absolute top-0 bottom-0 w-0.5 bg-slate-900/70"
                        style={{ left: `${Math.min(99.5, f.requiredPercentage)}%` }}
                        title={`Required ${f.requiredPercentage}%`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Chart 2: Actual vs Projected Semester-End Attendance */}
          <div className="bg-white border border-slate-200/90 rounded-xl p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  02. Actual vs. Projected Attendance
                </h2>
                <p className="text-xs text-slate-500">
                  Current running % compared against semester-end projection
                </p>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-slate-600">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-xs bg-slate-800" /> Actual
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-xs bg-blue-700" /> Projected
                </span>
              </div>
            </div>

            <div className="space-y-3.5 pt-1">
              {forecasts.map((f) => {
                const actual = f.currentPercentage ?? 0;
                const proj = f.projectedPercentage ?? actual;
                return (
                  <div key={f.subject.id} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800 truncate">
                        {f.subject.code || f.subject.name}
                      </span>
                      <span className="font-mono tabular-nums text-slate-600">
                        {actual.toFixed(1)}% &rarr; {proj.toFixed(1)}%
                      </span>
                    </div>
                    <div className="space-y-1">
                      <div className="h-2 bg-slate-100 rounded overflow-hidden">
                        <div
                          className="h-full bg-slate-800 rounded"
                          style={{ width: `${Math.min(100, actual)}%` }}
                        />
                      </div>
                      <div className="h-2 bg-slate-100 rounded overflow-hidden">
                        <div
                          className="h-full bg-blue-500 rounded"
                          style={{ width: `${Math.min(100, proj)}%` }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Chart 3: Attendance Progress Over Time */}
          <div className="bg-white border border-slate-200/90 rounded-xl p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                03. Attendance Progress Over Time
              </h2>
              <p className="text-xs text-slate-500">
                Cumulative attendance trajectory across logged sessions
              </p>
            </div>
            {progressCurve.length < 2 ? (
              <div className="h-44 flex items-center justify-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                Log at least 2 class sessions to plot your cumulative attendance trajectory.
              </div>
            ) : (
              <div className="w-full overflow-x-auto">
                <svg
                  viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                  className="w-full h-48 overflow-visible"
                  role="img"
                  aria-label="Attendance progress over time"
                >
                  <defs>
                    <linearGradient id="attendwiseAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#1D4ED8" stopOpacity="0.16" />
                      <stop offset="100%" stopColor="#1D4ED8" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>

                  {[25, 50, 75, 100].map((tick) => {
                    const y = svgHeight - 24 - ((tick / 100) * (svgHeight - 40));
                    return (
                      <g key={tick}>
                        <line
                          x1={34}
                          y1={y}
                          x2={svgWidth - 10}
                          y2={y}
                          stroke={tick === defaultMinAttendance ? '#DC2626' : '#E2E8F0'}
                          strokeDasharray={tick === defaultMinAttendance ? '4 4' : undefined}
                        />
                        <text
                          x={0}
                          y={y + 4}
                          fontSize="10"
                          fill={tick === defaultMinAttendance ? '#DC2626' : '#64748B'}
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {tick}%
                        </text>
                      </g>
                    );
                  })}

                  <polygon
                    fill="url(#attendwiseAreaGrad)"
                    points={[
                      `36,${svgHeight - 24}`,
                      ...progressCurve.map((pt, i) => {
                        const x =
                          36 +
                          (i / Math.max(1, progressCurve.length - 1)) * (svgWidth - 56);
                        const y = svgHeight - 24 - (pt.pct / 100) * (svgHeight - 40);
                        return `${x},${y}`;
                      }),
                      `${36 + (svgWidth - 56)},${svgHeight - 24}`,
                    ].join(' ')}
                  />

                  <polyline
                    fill="none"
                    stroke="#1D4ED8"
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={progressCurve
                      .map((pt, i) => {
                        const x =
                          36 +
                          (i / Math.max(1, progressCurve.length - 1)) * (svgWidth - 56);
                        const y = svgHeight - 24 - (pt.pct / 100) * (svgHeight - 40);
                        return `${x},${y}`;
                      })
                      .join(' ')}
                  />

                  {progressCurve.map((pt, i) => {
                    const x =
                      36 + (i / Math.max(1, progressCurve.length - 1)) * (svgWidth - 56);
                    const y = svgHeight - 24 - (pt.pct / 100) * (svgHeight - 40);
                    return (
                      <g key={`${pt.label}-${i}`}>
                        <circle
                          cx={x}
                          cy={y}
                          r={3.5}
                          fill="#FFFFFF"
                          stroke="#1D4ED8"
                          strokeWidth="2"
                        />
                        {(i === 0 || i === progressCurve.length - 1) && (
                          <text
                            x={x}
                            y={svgHeight - 6}
                            fontSize="9"
                            textAnchor="middle"
                            fill="#64748B"
                            fontFamily="JetBrains Mono, monospace"
                          >
                            {pt.label}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}
          </div>

          {/* Chart 4: Monthly Attendance Trends */}
          <div className="bg-white border border-slate-200/90 rounded-xl p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                04. Monthly Attendance Trends
              </h2>
              <p className="text-xs text-slate-500">
                Recorded attended vs. missed sessions grouped by calendar month
              </p>
            </div>
            {monthlyStats.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                No dated session logs recorded yet. Mark classes on the Calendar to view monthly trends.
              </div>
            ) : (
              <div className="space-y-3 pt-1">
                {monthlyStats.map((m) => (
                  <div key={m.month} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-semibold text-slate-800">{m.month}</span>
                      <span className="font-mono tabular-nums text-slate-600">
                        {m.pct.toFixed(1)}% ({m.attended} attended · {m.missed} missed)
                      </span>
                    </div>
                    <div className="h-3 bg-slate-100 rounded overflow-hidden flex">
                      <div
                        className="h-full bg-emerald-500"
                        style={{ width: `${(m.attended / m.total) * 100}%` }}
                      />
                      <div
                        className="h-full bg-red-500"
                        style={{ width: `${(m.missed / m.total) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
