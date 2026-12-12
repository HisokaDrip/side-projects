import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { LANGUAGES, MODELS } from '../../../shared/types';
import type { Preferences, PublicSettings } from '../../../shared/types';
import { hasHiddenLabels, listInputDevices } from '../audio/devices';
import type { InputDevice } from '../audio/devices';
import { errorMessage } from '../hooks';
import { KeyField } from './KeyField';

const ENCRYPTION_NOTE: Record<PublicSettings['encryption'], string> = {
  os: 'Keys are encrypted with your operating system key store and never leave the main process.',
  basic: 'No system keyring was found, so keys are only lightly obfuscated on disk. Install a keyring such as GNOME Keyring for real encryption.',
  unavailable: 'Encryption is not available on this system, so keys are stored unencrypted in the settings file.'
};

function AudioHelp({ platform }: { platform: string }): ReactElement {
  if (platform === 'win32') {
    return (
      <p>
        System audio records everything this PC plays, which includes the other people on your call. It works with speakers or
        headphones and needs no extra setup.
      </p>
    );
  }
  if (platform === 'darwin') {
    return (
      <p>
        macOS needs a loopback device to hear call audio. Install{' '}
        <button type="button" className="link" onClick={() => window.copilot.app.openExternal('blackhole')}>
          BlackHole 2ch
        </button>
        , open Audio MIDI Setup, create a Multi-Output Device with your speakers or headphones plus BlackHole, set it as the
        system output, then choose BlackHole 2ch here.
      </p>
    );
  }
  return <p>Choose the &ldquo;Monitor of&rdquo; source that matches your speakers or headphones to capture call audio.</p>;
}

export function SettingsPanel({ settings }: { settings: PublicSettings }): ReactElement {
  const prefs = settings.prefs;
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceError, setDeviceError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [fontSize, setFontSize] = useState(prefs.overlayFontSize);
  const [keyterms, setKeyterms] = useState(prefs.keyterms.join(', '));
  const fontTimer = useRef(0);

  const savePrefs = useCallback(async (patch: Partial<Preferences>): Promise<void> => {
    setSaveError('');
    try {
      await window.copilot.settings.savePrefs(patch);
    } catch (failure) {
      setSaveError(errorMessage(failure));
    }
  }, []);

  const refreshDevices = useCallback(async (unlock: boolean): Promise<void> => {
    setDeviceError('');
    try {
      setDevices(await listInputDevices(unlock));
    } catch (failure) {
      setDeviceError(errorMessage(failure));
    }
  }, []);

  useEffect(() => {
    void refreshDevices(false);
    const onChange = (): void => void refreshDevices(false);
    navigator.mediaDevices.addEventListener('devicechange', onChange);
    return () => navigator.mediaDevices.removeEventListener('devicechange', onChange);
  }, [refreshDevices]);

  useEffect(() => setFontSize(prefs.overlayFontSize), [prefs.overlayFontSize]);
  useEffect(() => setKeyterms(prefs.keyterms.join(', ')), [prefs.keyterms]);
  useEffect(() => () => window.clearTimeout(fontTimer.current), []);

  const sources: Array<{ value: string; label: string }> = [];
  if (settings.systemAudioSupported) sources.push({ value: 'system', label: 'System audio (everything this PC plays)' });
  for (const device of devices) sources.push({ value: `device:${device.id}`, label: device.label });
  if (!sources.some((source) => source.value === prefs.audioSource)) {
    sources.push({ value: prefs.audioSource, label: `${prefs.audioSourceLabel} (not connected)` });
  }

  const commitKeyterms = (): void => {
    const next = keyterms
      .split(',')
      .map((term) => term.trim())
      .filter(Boolean);
    if (next.join('\n') !== prefs.keyterms.join('\n')) void savePrefs({ keyterms: next });
  };

  return (
    <div className="settings">
      <section className="card">
        <div className="card-head">
          <h2>API keys</h2>
        </div>
        <KeyField name="deepgram" label="Deepgram" status={settings.keys.deepgram} envName="DEEPGRAM_API_KEY">
          Speech-to-text for the call audio.{' '}
          <button type="button" className="link" onClick={() => window.copilot.app.openExternal('deepgramConsole')}>
            Get a key
          </button>
        </KeyField>
        <KeyField
          name="anthropic"
          label="Anthropic"
          status={settings.keys.anthropic}
          envName="ANTHROPIC_API_KEY"
          testableWithoutKey
        >
          Writes the suggested replies. If you signed in with <code>ant auth login</code> you can leave this empty; otherwise{' '}
          <button type="button" className="link" onClick={() => window.copilot.app.openExternal('anthropicConsole')}>
            create an API key
          </button>
          .
        </KeyField>
        <p className={settings.encryption === 'os' ? 'muted small' : 'warn small'}>{ENCRYPTION_NOTE[settings.encryption]}</p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Audio source</h2>
          <div className="inline-actions">
            {hasHiddenLabels(devices) && (
              <button type="button" className="ghost small" onClick={() => void refreshDevices(true)}>
                Show device names
              </button>
            )}
            <button type="button" className="ghost small" onClick={() => void refreshDevices(false)}>
              Refresh
            </button>
          </div>
        </div>
        <label className="field">
          <span>Listen to</span>
          <select
            value={prefs.audioSource}
            onChange={(event) => {
              const choice = sources.find((source) => source.value === event.target.value);
              if (choice) void savePrefs({ audioSource: choice.value, audioSourceLabel: choice.label.replace(/ \(not connected\)$/, '') });
            }}
          >
            {sources.map((source) => (
              <option key={source.value} value={source.value}>
                {source.label}
              </option>
            ))}
          </select>
        </label>
        {deviceError && <p className="field-error">{deviceError}</p>}
        <div className="help">
          <AudioHelp platform={settings.platform} />
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Answers</h2>
        </div>
        <div className="grid-2">
          <label className="field">
            <span>Model</span>
            <select value={prefs.model} onChange={(event) => void savePrefs({ model: event.target.value as Preferences['model'] })}>
              {MODELS.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}: {model.note}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Call language</span>
            <select value={prefs.language} onChange={(event) => void savePrefs({ language: event.target.value })}>
              {LANGUAGES.map((language) => (
                <option key={language.id} value={language.id}>
                  {language.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span>Key terms</span>
          <input
            type="text"
            value={keyterms}
            placeholder="Kubernetes, Acme Corp, Priya Raman"
            onChange={(event) => setKeyterms(event.target.value)}
            onBlur={commitKeyterms}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitKeyterms();
            }}
          />
        </label>
        <p className="help">Names, products and jargon the transcriber should listen for, separated by commas. Used for English calls.</p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Overlay and privacy</h2>
        </div>
        <label className="field">
          <span>
            Answer text size <em className="count">{fontSize}px</em>
          </span>
          <input
            type="range"
            min={12}
            max={24}
            step={1}
            value={fontSize}
            onChange={(event) => {
              const size = Number(event.target.value);
              setFontSize(size);
              window.clearTimeout(fontTimer.current);
              fontTimer.current = window.setTimeout(() => void savePrefs({ overlayFontSize: size }), 250);
            }}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={prefs.hideFromCapture}
            onChange={(event) => void savePrefs({ hideFromCapture: event.target.checked })}
          />
          <span>
            Hide Interview Copilot from screen sharing and recordings
            <em className="muted small block">Works on Windows 10 version 2004 or later and on macOS.</em>
          </span>
        </label>
        <div className="button-row">
          <button type="button" className="secondary" onClick={() => window.copilot.overlay.toggle()}>
            Show or hide overlay
          </button>
          <button type="button" className="secondary" onClick={() => window.copilot.overlay.resetPosition()}>
            Reset overlay position
          </button>
        </div>
        {!settings.clickThroughSupported && (
          <p className="muted small">On Linux the overlay can't pass clicks through to the window below it.</p>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Data</h2>
          <button type="button" className="ghost small" onClick={() => window.copilot.app.openLogs()}>
            Open logs
          </button>
        </div>
        <p className="muted small">
          Settings live in <code>{settings.dataDir}</code>. Call audio goes to Deepgram and transcripts go to Anthropic to produce
          answers. Transcripts and answers are kept in memory only and are never written to disk.
        </p>
        {saveError && <p className="field-error">{saveError}</p>}
      </section>
    </div>
  );
}
