import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  PauseCircle,
  RefreshCw,
  SkipForward,
  Slash,
  XCircle,
} from 'lucide-react';
import type { AgentStatus, SessionStatus, VerificationVerdict } from '../types/research';

function renderLifecycleBadge(status: AgentStatus | SessionStatus) {
  switch (status) {
    case 'PENDING':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 whitespace-nowrap shrink-0">
          <Clock className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
          <span>Pending</span>
        </span>
      );
    case 'RUNNING':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-300 whitespace-nowrap shrink-0">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" aria-hidden="true" />
          <span>Running</span>
        </span>
      );
    case 'RETRYING':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-300 whitespace-nowrap shrink-0">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-400" aria-hidden="true" />
          <span>Retrying</span>
        </span>
      );
    case 'COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300 whitespace-nowrap shrink-0">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
          <span>Completed</span>
        </span>
      );
    case 'COMPLETED_WITH_WARNINGS':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-300 whitespace-nowrap shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
          <span>Completed with Warnings</span>
        </span>
      );
    case 'NEEDS_REVIEW':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-300 whitespace-nowrap shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
          <span>Needs Review</span>
        </span>
      );
    case 'PAUSED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-300 whitespace-nowrap shrink-0">
          <PauseCircle className="w-3.5 h-3.5 text-sky-400" aria-hidden="true" />
          <span>Paused</span>
        </span>
      );
    case 'SKIPPED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 whitespace-nowrap shrink-0">
          <SkipForward className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
          <span>Skipped</span>
        </span>
      );
    case 'CANCELLED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 whitespace-nowrap shrink-0">
          <Slash className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
          <span>Cancelled</span>
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-300 whitespace-nowrap shrink-0">
          <XCircle className="w-3.5 h-3.5 text-rose-400" aria-hidden="true" />
          <span>Failed</span>
        </span>
      );
    case 'QUEUED':
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 whitespace-nowrap shrink-0">
          <Clock className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
          <span>Queued</span>
        </span>
      );
  }
}

export function AgentStatusIndicator({ status }: { status: AgentStatus }) {
  return renderLifecycleBadge(status);
}

export function SessionStatusIndicator({ status }: { status: SessionStatus }) {
  return renderLifecycleBadge(status);
}

export function VerdictIndicator({ verdict }: { verdict: VerificationVerdict }) {
  switch (verdict) {
    case 'Verified':
    case 'Supported':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300 whitespace-nowrap shrink-0">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
          <span>{verdict}</span>
        </span>
      );
    case 'Partially Verified':
    case 'Partially Supported':
    case 'Needs Review':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-300 whitespace-nowrap shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
          <span>{verdict}</span>
        </span>
      );
    case 'Contradicted':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-300 whitespace-nowrap shrink-0">
          <XCircle className="w-3.5 h-3.5 text-rose-400" aria-hidden="true" />
          <span>Contradicted</span>
        </span>
      );
    case 'Unverifiable':
    case 'Insufficient Evidence':
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 whitespace-nowrap shrink-0">
          <Clock className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
          <span>{verdict}</span>
        </span>
      );
  }
}
