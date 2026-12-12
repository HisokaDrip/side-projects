import { useState } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import type { Profile, PublicSettings } from '../../../shared/types';
import { errorMessage } from '../hooks';

const LIMITS = { role: 200, company: 200, resume: 30_000, notes: 10_000 } as const;

function sameProfile(a: Profile, b: Profile): boolean {
  return a.role === b.role && a.company === b.company && a.resume === b.resume && a.notes === b.notes;
}

export function ProfilePanel({ settings }: { settings: PublicSettings }): ReactElement {
  const [draft, setDraft] = useState<Profile>(settings.profile);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState('');
  const dirty = !sameProfile(draft, settings.profile);

  const update = (field: keyof Profile) => (value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    if (state !== 'saving') setState('idle');
  };

  const save = async (): Promise<void> => {
    setState('saving');
    setError('');
    try {
      const next = await window.copilot.settings.saveProfile(draft);
      setDraft(next.profile);
      setState('saved');
    } catch (failure) {
      setError(errorMessage(failure));
      setState('error');
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (dirty) void save();
    }
  };

  return (
    <form
      className="profile card"
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="card-head">
        <h2>Profile</h2>
        <span className="muted small">Context for every answer. Saved only on this computer.</span>
      </div>

      <div className="grid-2">
        <label className="field">
          <span>Role</span>
          <input
            type="text"
            value={draft.role}
            maxLength={LIMITS.role}
            placeholder="Senior backend engineer"
            onChange={(event) => update('role')(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Company</span>
          <input
            type="text"
            value={draft.company}
            maxLength={LIMITS.company}
            placeholder="Who you are talking to"
            onChange={(event) => update('company')(event.target.value)}
          />
        </label>
      </div>

      <label className="field grow">
        <span>
          Resume <em className="count">{draft.resume.length.toLocaleString()} / {LIMITS.resume.toLocaleString()}</em>
        </span>
        <textarea
          value={draft.resume}
          maxLength={LIMITS.resume}
          rows={12}
          placeholder="Paste your resume as plain text."
          onChange={(event) => update('resume')(event.target.value)}
        />
      </label>

      <label className="field">
        <span>
          Notes <em className="count">{draft.notes.length.toLocaleString()} / {LIMITS.notes.toLocaleString()}</em>
        </span>
        <textarea
          value={draft.notes}
          maxLength={LIMITS.notes}
          rows={5}
          placeholder="Job description, projects to mention, numbers to remember, or the side you are arguing in a debate."
          onChange={(event) => update('notes')(event.target.value)}
        />
      </label>

      <div className="form-actions">
        {state === 'saved' && !dirty && <span className="ok small">Saved</span>}
        {state === 'error' && <span className="field-error">{error}</span>}
        {dirty && state !== 'saving' && <span className="muted small">Unsaved changes</span>}
        <button type="submit" className="primary" disabled={!dirty || state === 'saving'}>
          {state === 'saving' ? 'Saving' : 'Save profile'}
        </button>
      </div>
    </form>
  );
}
