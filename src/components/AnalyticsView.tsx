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
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-ink tracking-[-0.02em] font-display">
          Analytics
        </h1>
        <p className="text-xs text-muted mt-1">
          Compare courses against target thresholds, monthly records, and projected semester standings.
        </p>
      </div>

      {forecasts.length === 0 ? (
        <div className="aw-card-3d p-10 text-center text-xs text-muted">
          Add courses and log attendance records to populate analytics.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Course comparison */}
          <section className="aw-card-3d p-5 space-y-5">
            <div className="flex items-baseline justify-between gap-4 border-b border-rule pb-3">
              <div>
                <h2 className="text-base font-semibold text-ink font-display">
                  Course attendance vs threshold
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Vertical tick marks each course&apos;s minimum requirement
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-muted shrink-0">
                Default {defaultMinAttendance}%
              </span>
            </div>

            <div className="space-y-3.5">
              {forecasts.map((f) => {
                const pct = f.currentPercentage ?? 0;
                const barClass =
                  f.status === 'critical'
                    ? 'bg-crit'
                    : f.status === 'warning'
                    ? 'bg-warn'
                    : f.status === 'safe'
                    ? 'bg-safe'
                    : 'bg-rule';
                return (
                  <div key={f.subject.id} className="space-y-1.5">
                    <div className="flex items-baseline justify-between text-xs gap-3">
                      <span className="font-medium text-ink truncate">
                        {f.subject.name}
                      </span>
                      <span className="font-mono tabular-nums text-muted shrink-0">
                        {formatPct(f.currentPercentage)} ({f.attended}/{f.conducted})
                      </span>
                    </div>
                    <div className="relative h-2.5 bg-subtle rounded-xs overflow-hidden">
                      <div
                        className={`h-full rounded-xs ${barClass}`}
                        style={{
                          width: `${Math.min(100, Math.max(0, pct))}%`,
                        }}
                      />
                      <div
                        className="absolute inset-y-0 w-px bg-ink/70"
                        style={{ left: `${Math.min(99.5, f.requiredPercentage)}%` }}
                        title={`Required ${f.requiredPercentage}%`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Current vs projected */}
          <section className="aw-card-3d p-5 space-y-5">
            <div className="flex items-baseline justify-between gap-4 border-b border-rule pb-3">
              <div>
                <h2 className="text-base font-semibold text-ink font-display">
                  Current vs semester-end projection
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Includes active planned absences and upcoming classes
                </p>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-muted shrink-0">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-warn/85" /> Current
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[#0e29de]" /> Projected
                </span>
              </div>
            </div>

            <div className="space-y-3.5">
              {forecasts.map((f) => {
                const actual = f.currentPercentage ?? 0;
                const proj = f.projectedPercentage ?? actual;
                return (
                  <div key={f.subject.id} className="space-y-1.5">
                    <div className="flex items-baseline justify-between text-xs gap-3">
                      <span className="font-medium text-ink truncate">
                        {f.subject.code || f.subject.name}
                      </span>
                      <span className="font-mono tabular-nums text-muted shrink-0">
                        {actual.toFixed(1)}% to {proj.toFixed(1)}%
                      </span>
                    </div>
                    <div className="space-y-1">
                      <div className="h-2 bg-subtle rounded-full overflow-hidden">
                        <div
                          className="h-full bg-warn/85 rounded-full transition-all duration-300"
                          style={{ width: `${Math.min(100, actual)}%` }}
                        />
                      </div>
                      <div className="h-2 bg-subtle rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${Math.min(100, proj)}%`,
                            background: 'linear-gradient(90deg, #0e29de 0%, #4c6bff 100%)',
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Cumulative curve */}
          <section className="aw-card-3d p-5 space-y-5">
            <div className="border-b border-rule pb-3">
              <h2 className="text-base font-semibold text-ink font-display">
                Cumulative attendance trajectory
              </h2>
              <p className="text-xs text-muted mt-0.5">
                Running percentage after each logged session
              </p>
            </div>
            {progressCurve.length < 2 ? (
              <div className="h-44 flex items-center justify-center text-xs text-muted border border-dashed border-rule rounded-md px-4 text-center">
                Log at least 2 class sessions to plot your running trajectory.
              </div>
            ) : (
              <div className="w-full overflow-x-auto">
                <svg
                  viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                  className="w-full h-48 overflow-visible"
                  role="img"
                  aria-label="Attendance trajectory over time"
                >
                  <defs>
                    <linearGradient id="attendwiseInkArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" style={{ stopColor: '#0e29de', stopOpacity: 0.42 }} />
                      <stop offset="65%" style={{ stopColor: '#4c6bff', stopOpacity: 0.14 }} />
                      <stop offset="100%" style={{ stopColor: '#0e29de', stopOpacity: 0.0 }} />
                    </linearGradient>
                  </defs>

                  {[25, 50, 75, 100].map((tick) => {
                    const y = svgHeight - 24 - (tick / 100) * (svgHeight - 40);
                    const isTarget = tick === defaultMinAttendance;
                    return (
                      <g key={tick}>
                        <line
                          x1={34}
                          y1={y}
                          x2={svgWidth - 10}
                          y2={y}
                          style={{
                            stroke: isTarget ? 'var(--aw-warn)' : 'var(--aw-rule)',
                          }}
                          strokeDasharray={isTarget ? '4 4' : undefined}
                        />
                        <text
                          x={0}
                          y={y + 4}
                          fontSize="10"
                          style={{
                            fill: isTarget ? 'var(--aw-warn)' : 'var(--aw-muted)',
                            fontFamily: 'IBM Plex Mono, monospace',
                          }}
                        >
                          {tick}%
                        </text>
                      </g>
                    );
                  })}

                  <polygon
                    fill="url(#attendwiseInkArea)"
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
                    style={{ stroke: 'var(--aw-accent)' }}
                    strokeWidth="2.25"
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
                          r={3.25}
                          style={{
                            fill: 'var(--aw-surface)',
                            stroke: 'var(--aw-accent)',
                          }}
                          strokeWidth="1.75"
                        />
                        {(i === 0 || i === progressCurve.length - 1) && (
                          <text
                            x={x}
                            y={svgHeight - 6}
                            fontSize="9"
                            textAnchor="middle"
                            style={{
                              fill: 'var(--aw-muted)',
                              fontFamily: 'IBM Plex Mono, monospace',
                            }}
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
          </section>

          {/* Monthly breakdown */}
          <section className="aw-card-3d p-5 space-y-5">
            <div className="border-b border-rule pb-3">
              <h2 className="text-base font-semibold text-ink font-display">
                Monthly attendance breakdown
              </h2>
              <p className="text-xs text-muted mt-0.5">
                Attended and missed sessions grouped by calendar month
              </p>
            </div>
            {monthlyStats.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-xs text-muted border border-dashed border-rule rounded-md px-4 text-center">
                No dated logs yet. Mark classes in Calendar to see monthly patterns.
              </div>
            ) : (
              <div className="space-y-3.5">
                {monthlyStats.map((m) => (
                  <div key={m.month} className="space-y-1.5">
                    <div className="flex items-baseline justify-between text-xs gap-3">
                      <span className="font-mono font-medium text-ink">{m.month}</span>
                      <span className="font-mono tabular-nums text-muted">
                        {m.pct.toFixed(1)}% ({m.attended} attended, {m.missed} missed)
                      </span>
                    </div>
                    <div className="h-2.5 bg-subtle rounded-xs overflow-hidden flex">
                      <div
                        className="h-full bg-safe"
                        style={{ width: `${(m.attended / m.total) * 100}%` }}
                      />
                      <div
                        className="h-full bg-crit"
                        style={{ width: `${(m.missed / m.total) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
