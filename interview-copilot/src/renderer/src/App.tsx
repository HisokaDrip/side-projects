import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useSession, useSettings, useToasts } from './hooks';
import { StatusPill, ToastStack } from './components/common';
import { LivePanel } from './components/LivePanel';
import { ProfilePanel } from './components/ProfilePanel';
import { SettingsPanel } from './components/SettingsPanel';

export type Tab = 'live' | 'profile' | 'settings';

const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'live', label: 'Live' },
  { id: 'profile', label: 'Profile' },
  { id: 'settings', label: 'Settings' }
];

export function App(): ReactElement {
  const settings = useSettings();
  const snapshot = useSession();
  const [toasts, dismiss] = useToasts();
  const [tab, setTab] = useState<Tab>('live');
  const routed = useRef(false);

  useEffect(() => {
    if (!settings || routed.current) return;
    routed.current = true;
    if (!settings.keys.deepgram.set) setTab('settings');
  }, [settings]);

  if (!settings || !snapshot) return <div className="app loading">Loading</div>;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          Interview Copilot
        </div>
        <nav className="tabs" role="tablist" aria-label="Sections">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={tab === item.id ? 'tab active' : 'tab'}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <StatusPill snapshot={snapshot} />
      </header>

      <main className="content">
        <section hidden={tab !== 'live'} className="panel-host">
          <LivePanel settings={settings} snapshot={snapshot} onNavigate={setTab} />
        </section>
        <section hidden={tab !== 'profile'} className="panel-host">
          <ProfilePanel settings={settings} />
        </section>
        <section hidden={tab !== 'settings'} className="panel-host">
          <SettingsPanel settings={settings} />
        </section>
      </main>

      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}
