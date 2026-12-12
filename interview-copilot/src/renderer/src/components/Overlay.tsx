import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactElement } from 'react';
import { acceleratorFor } from '../../../shared/hotkeys';
import { useLevel, useSession, useSettings, useToasts } from '../hooks';
import { AnswerText, LevelMeter, statusText, ToastStack } from './common';
import { BoltIcon, CloseIcon, GripIcon } from './Icons';

type DragKind = 'move' | 'resize';

function useOverlayPointer(clickThrough: boolean): {
  enter: () => void;
  leave: () => void;
  begin: (kind: DragKind) => (event: ReactPointerEvent<HTMLElement>) => void;
} {
  const dragging = useRef(false);
  const api = window.copilot.overlay;

  const enter = useCallback(() => {
    if (clickThrough) api.setInteractive(true);
  }, [api, clickThrough]);

  const leave = useCallback(() => {
    if (clickThrough && !dragging.current) api.setInteractive(false);
  }, [api, clickThrough]);

  const begin = useCallback(
    (kind: DragKind) => (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
      event.preventDefault();
      const target = event.currentTarget;
      const pointerId = event.pointerId;
      const startX = event.screenX;
      const startY = event.screenY;
      const startWidth = window.innerWidth;
      const startHeight = window.innerHeight;
      let frame = 0;
      let dx = 0;
      let dy = 0;

      const flush = (): void => {
        frame = 0;
        if (kind === 'move') api.dragMove(dx, dy);
        else api.resize(startWidth + dx, startHeight + dy);
      };
      const move = (moveEvent: PointerEvent): void => {
        dx = moveEvent.screenX - startX;
        dy = moveEvent.screenY - startY;
        if (!frame) frame = window.requestAnimationFrame(flush);
      };
      const end = (): void => {
        target.removeEventListener('pointermove', move);
        target.removeEventListener('pointerup', end);
        target.removeEventListener('pointercancel', end);
        if (frame) window.cancelAnimationFrame(frame);
        flush();
        if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
        dragging.current = false;
        if (!target.matches(':hover')) leave();
      };

      dragging.current = true;
      if (kind === 'move') api.dragStart();
      target.setPointerCapture(pointerId);
      target.addEventListener('pointermove', move);
      target.addEventListener('pointerup', end);
      target.addEventListener('pointercancel', end);
    },
    [api, leave]
  );

  return { enter, leave, begin };
}

export function Overlay(): ReactElement {
  const snapshot = useSession();
  const settings = useSettings();
  const level = useLevel();
  const [toasts] = useToasts();
  const bodyRef = useRef<HTMLDivElement>(null);
  const clickThrough = settings?.clickThroughSupported ?? false;
  const { enter, leave, begin } = useOverlayPointer(clickThrough);
  const platform = window.copilot.platform;

  const latest = snapshot?.turns.at(-1);
  const answerKey = latest ? `${latest.id}:${latest.answer.length}:${latest.status}` : '';

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [answerKey, snapshot?.interim]);

  useEffect(() => {
    document.documentElement.style.setProperty('--answer-size', `${settings?.prefs.overlayFontSize ?? 16}px`);
  }, [settings?.prefs.overlayFontSize]);

  if (!snapshot || !settings) return <div className="overlay" />;

  const status = statusText(snapshot);
  const mode = snapshot.mode;
  const kind = latest && latest.mode === 'debate' ? latest.kind : 'answer';
  const heard = snapshot.interim || latest?.question || '';
  const listening = snapshot.status === 'listening';

  let placeholder = '';
  if (!latest) {
    if (snapshot.status === 'idle') placeholder = `Press ${acceleratorFor('toggleListening', platform)} to start listening.`;
    else if (snapshot.status === 'starting') placeholder = 'Connecting to the call audio...';
    else placeholder = 'Listening. Suggestions appear here when the other person speaks.';
  }

  return (
    <div className={`overlay kind-${kind}`}>
      <header
        className="ov-header interactive"
        onPointerEnter={enter}
        onPointerLeave={leave}
        onPointerDown={begin('move')}
      >
        <span className={`ov-status tone-${status.tone}`}>
          <span className="dot" />
          {status.label}
        </span>
        <button
          type="button"
          className="ov-mode"
          title={`Switch mode (${acceleratorFor(mode === 'interview' ? 'modeDebate' : 'modeInterview', platform)})`}
          onClick={() => window.copilot.session.setMode(mode === 'interview' ? 'debate' : 'interview')}
        >
          {mode === 'interview' ? 'Interview' : 'Debate'}
        </button>
        {listening && <LevelMeter level={level} bars={4} />}
        <span className="ov-spacer" />
        <button
          type="button"
          className="ov-icon"
          title={`Answer now (${acceleratorFor('answerNow', platform)})`}
          aria-label="Answer now"
          onClick={() => window.copilot.session.answerNow()}
        >
          <BoltIcon width={14} height={14} />
        </button>
        <button
          type="button"
          className="ov-icon"
          title={`Hide overlay (${acceleratorFor('toggleOverlay', platform)})`}
          aria-label="Hide overlay"
          onClick={() => {
            leave();
            window.copilot.overlay.hide();
          }}
        >
          <CloseIcon width={14} height={14} />
        </button>
      </header>

      <div className="ov-body" ref={bodyRef}>
        {heard && <p className={snapshot.interim ? 'ov-heard live' : 'ov-heard'}>{heard}</p>}
        {latest ? (
          latest.status === 'error' && !latest.answer ? (
            <p className="ov-error">{latest.error}</p>
          ) : (
            <p className="ov-answer">
              <AnswerText turn={latest} />
            </p>
          )
        ) : (
          <p className="ov-placeholder">{placeholder}</p>
        )}
      </div>

      <ToastStack toasts={toasts} />

      <div
        className="ov-grip interactive"
        onPointerEnter={enter}
        onPointerLeave={leave}
        onPointerDown={begin('resize')}
        title="Resize"
      >
        <GripIcon width={12} height={12} />
      </div>
    </div>
  );
}
