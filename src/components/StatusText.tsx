import { AlertTriangle, CheckCircle2, MinusCircle, XCircle } from 'lucide-react';
import { RiskStatus } from '../types/attendwise.ts';

export function RiskLabel({ status }: { status: RiskStatus }) {
  if (status === 'safe') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-safe">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>Safe</span>
      </span>
    );
  }
  if (status === 'warning') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warn">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>Near limit</span>
      </span>
    );
  }
  if (status === 'critical') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-crit">
        <XCircle className="w-3.5 h-3.5 shrink-0" />
        <span>Below target</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
      <MinusCircle className="w-3.5 h-3.5 shrink-0" />
      <span>No classes yet</span>
    </span>
  );
}

export function formatPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val.toFixed(2)}%`;
}
