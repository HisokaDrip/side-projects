import type { ReactElement } from 'react';
import type { SessionSnapshot, Toast, Turn } from '../../../shared/types';

export function AnswerText({ turn }: { turn: Turn }): ReactElement {
  return (
    <span className="answer-text">
      {turn.kind !== 'answer' && (
        <span className={`label label-${turn.kind}`}>{turn.kind === 'interrupt' ? 'INTERRUPT' : 'WAIT'}</span>
      )}
      {turn.answer}
      {turn.status === 'streaming' && <span className="caret" aria-hidden="true" />}
    </span>
  );
}

export function LevelMeter({ level, bars = 5 }: { level: number; bars?: number }): ReactElement {
  const lit = Math.round(level * bars);
  return (
    <span className="level-meter" role="meter" aria-valuemin={0} aria-valuemax={1} aria-valuenow={level} aria-label="Audio level">
      {Array.from({ length: bars }, (_, index) => (
        <span key={index} className={index < lit ? 'bar on' : 'bar'} style={{ height: `${30 + (index * 70) / (bars - 1)}%` }} />
      ))}
    </span>
  );
}

export function statusText(snapshot: SessionSnapshot): { label: string; tone: 'idle' | 'live' | 'warn' } {
  if (snapshot.status === 'starting') return { label: 'Connecting', tone: 'warn' };
  if (snapshot.status === 'stopping') return { label: 'Stopping', tone: 'warn' };
  if (snapshot.status === 'listening') {
    if (snapshot.transcriber === 'reconnecting') return { label: 'Reconnecting', tone: 'warn' };
    return { label: 'Listening', tone: 'live' };
  }
  return { label: 'Not listening', tone: 'idle' };
}

export function StatusPill({ snapshot }: { snapshot: SessionSnapshot }): ReactElement {
  const { label, tone } = statusText(snapshot);
  return (
    <span className={`status-pill tone-${tone}`}>
      <span className="dot" />
      {label}
    </span>
  );
}

export function ToastStack({ toasts, onDismiss }: { toasts: Toast[]; onDismiss?: (id: number) => void }): ReactElement {
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.level}`}>
          <span className="toast-message">{toast.message}</span>
          {onDismiss && (
            <button type="button" className="toast-close" onClick={() => onDismiss(toast.id)} aria-label="Dismiss">
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
