import { useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import type { KeyName, KeyStatus, KeyTestResult } from '../../../shared/types';
import { errorMessage } from '../hooks';

interface Props {
  name: KeyName;
  label: string;
  status: KeyStatus;
  envName: string;
  testableWithoutKey?: boolean;
  children?: ReactNode;
}

type Busy = 'save' | 'test' | 'clear' | null;

export function KeyField({ name, label, status, envName, testableWithoutKey = false, children }: Props): ReactElement {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<Busy>(null);
  const [result, setResult] = useState<KeyTestResult | null>(null);

  const run = async (kind: Exclude<Busy, null>, action: () => Promise<KeyTestResult | null>): Promise<void> => {
    setBusy(kind);
    setResult(null);
    try {
      setResult(await action());
    } catch (failure) {
      setResult({ ok: false, message: errorMessage(failure) });
    } finally {
      setBusy(null);
    }
  };

  const save = (): Promise<void> =>
    run('save', async () => {
      await window.copilot.settings.setKey(name, value);
      setValue('');
      return window.copilot.settings.testKey(name);
    });

  const statusLine =
    status.source === 'saved'
      ? `Saved ${status.hint}`
      : status.source === 'env'
        ? `Using ${envName} ${status.hint}`
        : 'Not set';

  return (
    <div className="key-field">
      <div className="field-head">
        <span className="field-label">{label}</span>
        <span className={status.set ? 'key-status set' : 'key-status'}>{statusLine}</span>
      </div>
      <form
        className="key-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim()) void save();
        }}
      >
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label={`${label} key`}
          placeholder={status.set ? 'Paste a new key to replace it' : 'Paste your key'}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <button type="submit" className="primary" disabled={!value.trim() || busy !== null}>
          {busy === 'save' ? 'Saving' : 'Save'}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy !== null || (!status.set && !testableWithoutKey)}
          onClick={() => void run('test', () => window.copilot.settings.testKey(name))}
        >
          {busy === 'test' ? 'Testing' : 'Test'}
        </button>
        {status.source === 'saved' && (
          <button
            type="button"
            className="ghost danger-text"
            disabled={busy !== null}
            onClick={() =>
              void run('clear', async () => {
                await window.copilot.settings.clearKey(name);
                return null;
              })
            }
          >
            Remove
          </button>
        )}
      </form>
      {result && <p className={result.ok ? 'ok small' : 'field-error'}>{result.message}</p>}
      {children && <div className="help">{children}</div>}
    </div>
  );
}
