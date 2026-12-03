import { AlertTriangle, CheckCircle2, MinusCircle, XCircle } from 'lucide-react';
import { RiskStatus } from '../types/attendwise.ts';

export function RiskLabel({ status }: { status: RiskStatus }) {
  if (status === 'safe') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>Safe</span>
      </span>
    );
  }
  if (status === 'warning') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>Warning</span>
      </span>
    );
  }
  if (status === 'critical') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700">
        <XCircle className="w-3.5 h-3.5 shrink-0" />
        <span>Critical</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
      <MinusCircle className="w-3.5 h-3.5 shrink-0" />
      <span>No Classes Yet</span>
    </span>
  );
}

export function formatPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val.toFixed(2)}%`;
}
