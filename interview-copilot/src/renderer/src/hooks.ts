import { useCallback, useEffect, useState } from 'react';
import type { Unsubscribe } from '../../shared/api';
import type { HotkeyStatus, OverlayState, PublicSettings, SessionSnapshot, Toast } from '../../shared/types';

function useLive<T>(load: () => Promise<T>, subscribe: (listener: (value: T) => void) => Unsubscribe): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let alive = true;
    let pushed = false;
    const unsubscribe = subscribe((next) => {
      pushed = true;
      if (alive) setValue(next);
    });
    load()
      .then((initial) => {
        if (alive && !pushed) setValue(initial);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [load, subscribe]);
  return value;
}

const loadSettings = (): Promise<PublicSettings> => window.copilot.settings.get();
const subscribeSettings = (listener: (value: PublicSettings) => void): Unsubscribe => window.copilot.settings.onChange(listener);
const loadSession = (): Promise<SessionSnapshot> => window.copilot.session.get();
const subscribeSession = (listener: (value: SessionSnapshot) => void): Unsubscribe => window.copilot.session.onState(listener);
const loadOverlay = (): Promise<OverlayState> => window.copilot.overlay.get();
const subscribeOverlay = (listener: (value: OverlayState) => void): Unsubscribe => window.copilot.overlay.onState(listener);

export function useSettings(): PublicSettings | null {
  return useLive(loadSettings, subscribeSettings);
}

export function useSession(): SessionSnapshot | null {
  return useLive(loadSession, subscribeSession);
}

export function useOverlayState(): OverlayState | null {
  return useLive(loadOverlay, subscribeOverlay);
}

export function useHotkeys(): HotkeyStatus[] {
  const [hotkeys, setHotkeys] = useState<HotkeyStatus[]>([]);
  useEffect(() => {
    let alive = true;
    window.copilot.hotkeys
      .get()
      .then((list) => {
        if (alive) setHotkeys(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return hotkeys;
}

export function useLevel(): number {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    let decay = 0;
    const unsubscribe = window.copilot.audio.onLevel((next) => {
      setLevel(next);
      window.clearTimeout(decay);
      decay = window.setTimeout(() => setLevel(0), 400);
    });
    return () => {
      window.clearTimeout(decay);
      unsubscribe();
    };
  }, []);
  return level;
}

export function useToasts(): [Toast[], (id: number) => void] {
  const [toasts, setToasts] = useState<Toast[]>([]);
  useEffect(() => {
    const timers = new Set<number>();
    const unsubscribe = window.copilot.app.onToast((toast) => {
      setToasts((list) => [...list.filter((item) => item.message !== toast.message), toast].slice(-3));
      const timer = window.setTimeout(
        () => {
          timers.delete(timer);
          setToasts((list) => list.filter((item) => item.id !== toast.id));
        },
        toast.level === 'error' ? 9_000 : 5_000
      );
      timers.add(timer);
    });
    return () => {
      unsubscribe();
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, []);
  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((item) => item.id !== id)), []);
  return [toasts, dismiss];
}

export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/, '');
}
