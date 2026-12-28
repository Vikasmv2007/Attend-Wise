import { AlertTriangle, CheckCircle2, MinusCircle, XCircle } from 'lucide-react';
import { RiskStatus } from '../types/attendwise.ts';

export function RiskLabel({ status }: { status: RiskStatus }) {
  if (status === 'safe') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-safe-soft/75 border border-safe/25 px-2.5 py-0.5 text-xs font-semibold text-safe shadow-[0_0_12px_-4px_rgba(16,185,129,0.55)]">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>Safe</span>
      </span>
    );
  }
  if (status === 'warning') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft/75 border border-warn/25 px-2.5 py-0.5 text-xs font-semibold text-warn shadow-[0_0_12px_-4px_rgba(252,167,9,0.5)]">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>Near limit</span>
      </span>
    );
  }
  if (status === 'critical') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-crit-soft/75 border border-crit/25 px-2.5 py-0.5 text-xs font-semibold text-crit shadow-[0_0_12px_-4px_rgba(244,63,94,0.5)]">
        <XCircle className="w-3.5 h-3.5 shrink-0" />
        <span>Below target</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-subtle border border-rule px-2.5 py-0.5 text-xs font-medium text-muted">
      <MinusCircle className="w-3.5 h-3.5 shrink-0" />
      <span>No classes yet</span>
    </span>
  );
}

export function formatPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val.toFixed(2)}%`;
}
