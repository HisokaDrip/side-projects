import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { displayAccelerator } from '../../../shared/hotkeys';
import { MODELS } from '../../../shared/types';
import type { Mode, PublicSettings, SessionSnapshot } from '../../../shared/types';
import type { Tab } from '../App';
import { errorMessage, useHotkeys, useLevel, useOverlayState } from '../hooks';
import { AnswerText, LevelMeter } from './common';
import { BoltIcon, LayersIcon, MicIcon, StopIcon, TrashIcon } from './Icons';

interface Props {
  settings: PublicSettings;
  snapshot: SessionSnapshot;
  onNavigate(tab: Tab): void;
}

const MODES: ReadonlyArray<{ id: Mode; label: string }> = [
  { id: 'interview', label: 'Interview' },
  { id: 'debate', label: 'Debate' }
];

export function LivePanel({ settings, snapshot, onNavigate }: Props): ReactElement {
  const level = useLevel();
  const hotkeys = useHotkeys();
  const overlay = useOverlayState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  const latest = snapshot.turns.at(-1);
  const scrollKey = `${snapshot.turns.length}:${latest?.answer.length ?? 0}:${snapshot.interim.length}`;

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [scrollKey]);

  const idle = snapshot.status === 'idle';
  const transitioning = snapshot.status === 'starting' || snapshot.status === 'stopping';
  const model = MODELS.find((item) => item.id === snapshot.model);

  const toggleListening = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      if (idle) await window.copilot.session.start();
      else await window.copilot.session.stop();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const missing: Array<{ label: string; tab: Tab }> = [];
  if (!settings.keys.deepgram.set) missing.push({ label: 'Add a Deepgram key for transcription', tab: 'settings' });
  if (!settings.keys.anthropic.set) {
    missing.push({ label: 'Add an Anthropic API key (skip this if you signed in with ant auth login)', tab: 'settings' });
  }
  if (!settings.profile.role && !settings.profile.resume) missing.push({ label: 'Add your role and resume', tab: 'profile' });

  return (
    <div className="live">
      <div className="conversation card">
        <div className="card-head">
          <h2>Conversation</h2>
          {snapshot.turns.length > 0 && (
            <button type="button" className="ghost small" onClick={() => window.copilot.session.clear()}>
              <TrashIcon width={13} height={13} />
              Clear
            </button>
          )}
        </div>

        {missing.length > 0 && (
          <div className="setup">
            <p className="setup-title">Finish setup</p>
            <ul>
              {missing.map((item) => (
                <li key={item.label}>
                  <button type="button" className="link" onClick={() => onNavigate(item.tab)}>
                    {item.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="turns" ref={listRef}>
          {snapshot.turns.length === 0 && !snapshot.interim && (
            <div className="empty">
              <p>Start listening, then join your call.</p>
              <p className="muted">
                What the other person says appears here with a suggested reply. The same reply shows in the overlay, which stays
                on top of your meeting and is hidden from screen sharing.
              </p>
            </div>
          )}
          {snapshot.turns.map((turn) => (
            <article key={turn.id} className={`turn kind-${turn.kind} status-${turn.status}`}>
              <p className="turn-q">{turn.question}</p>
              {turn.status === 'error' && !turn.answer ? (
                <p className="turn-error">{turn.error}</p>
              ) : (
                <p className="turn-a">
                  <AnswerText turn={turn} />
                </p>
              )}
              <p className="turn-meta">
                {turn.mode === 'debate' ? 'Debate' : 'Interview'}
                {turn.firstTokenMs !== undefined && ` · first words in ${(turn.firstTokenMs / 1000).toFixed(1)} s`}
                {turn.status === 'cancelled' && ' · cut off by the next question'}
              </p>
            </article>
          ))}
          {snapshot.interim && (
            <p className="interim">
              <span className="pulse" aria-hidden="true" />
              {snapshot.interim}
            </p>
          )}
        </div>
      </div>

      <aside className="sidebar">
        <div className="card controls">
          <button
            type="button"
            className={idle ? 'primary big' : 'danger big'}
            disabled={busy || transitioning}
            onClick={() => void toggleListening()}
          >
            {idle ? <MicIcon /> : <StopIcon />}
            {snapshot.status === 'starting' ? 'Starting' : snapshot.status === 'stopping' ? 'Stopping' : idle ? 'Start listening' : 'Stop listening'}
          </button>
          {error && <p className="field-error">{error}</p>}

          <div className="segmented" role="radiogroup" aria-label="Mode">
            {MODES.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={snapshot.mode === item.id}
                className={snapshot.mode === item.id ? 'segment active' : 'segment'}
                onClick={() => window.copilot.session.setMode(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="hint">
            {snapshot.mode === 'interview'
              ? 'Answers the latest question as you, using your profile.'
              : 'Says whether to interrupt now or wait, with a counterpoint or a plan.'}
          </p>

          <div className="button-row">
            <button type="button" className="secondary" onClick={() => window.copilot.session.answerNow()}>
              <BoltIcon width={14} height={14} />
              Answer now
            </button>
            <button type="button" className="secondary" onClick={() => window.copilot.overlay.toggle()}>
              <LayersIcon width={14} height={14} />
              {overlay?.visible ? 'Hide overlay' : 'Show overlay'}
            </button>
          </div>

          <dl className="facts">
            <div>
              <dt>Audio</dt>
              <dd>
                <span className="ellipsis">{snapshot.audioLabel || settings.prefs.audioSourceLabel}</span>
                {!idle && <LevelMeter level={level} />}
              </dd>
            </div>
            <div>
              <dt>Model</dt>
              <dd>{model?.label ?? snapshot.model}</dd>
            </div>
          </dl>
        </div>

        <div className="card hotkeys">
          <h2>Hotkeys</h2>
          <ul>
            {hotkeys.map((hotkey) => (
              <li key={hotkey.action} className={hotkey.registered ? '' : 'unavailable'}>
                <kbd>{displayAccelerator(hotkey.accelerator, settings.platform)}</kbd>
                <span>{hotkey.registered ? hotkey.label : `${hotkey.label} (in use by another app)`}</span>
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
  );
}
