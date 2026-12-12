import { ipcMain } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { EXTERNAL_LINKS, IPC } from '../shared/ipc';
import type { ExternalLink } from '../shared/ipc';
import type { KeyName, KeyTestResult, PublicSettings } from '../shared/types';
import type { AudioBridge } from './audio-bridge';
import type { HotkeyManager } from './hotkeys';
import type { Logger } from './log';
import type { Session } from './session';
import type { SettingsStore } from './settings';
import type { WindowManager } from './windows';

export interface IpcContext {
  windows: WindowManager;
  settings: SettingsStore;
  session: Session;
  audio: AudioBridge;
  hotkeys: HotkeyManager;
  logger: Logger;
  publicSettings(): PublicSettings;
  settingsChanged(previous: PublicSettings['prefs']): void;
  testKey(name: KeyName): Promise<KeyTestResult>;
  relayLevel(level: number): void;
  openExternal(url: string): void;
  openLogs(): void;
}

const MAX_CHUNK_BYTES = 64 * 1024;

function isKeyName(value: unknown): value is KeyName {
  return value === 'deepgram' || value === 'anthropic';
}

function finite(value: unknown, limit: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit ? value : null;
}

function toBuffer(value: unknown): Buffer | null {
  let buffer: Buffer | null = null;
  if (Buffer.isBuffer(value)) buffer = value;
  else if (value instanceof ArrayBuffer) buffer = Buffer.from(value);
  else if (ArrayBuffer.isView(value)) buffer = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (!buffer || buffer.length === 0 || buffer.length > MAX_CHUNK_BYTES || buffer.length % 2 !== 0) return null;
  return buffer;
}

export function registerIpc(ctx: IpcContext): void {
  const trusted = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => {
    const ok = ctx.windows.owns(event.sender) && event.senderFrame !== null && event.senderFrame.parent === null;
    if (!ok) ctx.logger.warn('ignored a message from an unknown sender');
    return ok;
  };

  const handle = (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      if (!trusted(event)) throw new Error('Unknown sender');
      return handler(event, ...args);
    });
  };

  const on = (channel: string, handler: (event: IpcMainEvent, ...args: unknown[]) => void): void => {
    ipcMain.on(channel, (event, ...args: unknown[]) => {
      if (!trusted(event)) return;
      try {
        handler(event, ...args);
      } catch (error) {
        ctx.logger.error(`handler for ${channel} failed`, error);
      }
    });
  };

  const fromMainWindow = (event: IpcMainEvent): boolean => ctx.windows.isMainContents(event.sender);

  handle(IPC.settingsGet, () => ctx.publicSettings());

  handle(IPC.settingsSaveProfile, (_event, profile) => {
    const previous = ctx.settings.prefs;
    ctx.settings.saveProfile(profile);
    ctx.settingsChanged(previous);
    return ctx.publicSettings();
  });

  handle(IPC.settingsSavePrefs, (_event, prefs) => {
    const previous = ctx.settings.prefs;
    ctx.settings.savePrefs(prefs);
    ctx.settingsChanged(previous);
    return ctx.publicSettings();
  });

  handle(IPC.settingsSetKey, (_event, name, value) => {
    if (!isKeyName(name)) throw new Error('Unknown key name.');
    const previous = ctx.settings.prefs;
    ctx.settings.setKey(name, value);
    ctx.settingsChanged(previous);
    return ctx.publicSettings();
  });

  handle(IPC.settingsClearKey, (_event, name) => {
    if (!isKeyName(name)) throw new Error('Unknown key name.');
    const previous = ctx.settings.prefs;
    ctx.settings.clearKey(name);
    ctx.settingsChanged(previous);
    return ctx.publicSettings();
  });

  handle(IPC.settingsTestKey, (_event, name) => {
    if (!isKeyName(name)) throw new Error('Unknown key name.');
    return ctx.testKey(name);
  });

  handle(IPC.sessionGet, () => ctx.session.snapshot());
  handle(IPC.sessionStart, () => ctx.session.start());
  handle(IPC.sessionStop, () => ctx.session.stop());
  on(IPC.sessionAnswerNow, () => ctx.session.answerNow());
  on(IPC.sessionClear, () => ctx.session.clear());
  on(IPC.sessionSetMode, (_event, mode) => {
    if (mode !== 'interview' && mode !== 'debate') return;
    const previous = ctx.settings.prefs;
    ctx.session.setMode(mode);
    ctx.settingsChanged(previous);
  });

  on(IPC.audioStarted, (event, requestId, label) => {
    if (!fromMainWindow(event) || typeof requestId !== 'number') return;
    ctx.audio.started(requestId, typeof label === 'string' && label.trim() ? label.slice(0, 200) : 'Audio input');
  });

  on(IPC.audioFailed, (event, requestId, message) => {
    if (!fromMainWindow(event) || typeof requestId !== 'number') return;
    ctx.audio.failed(requestId, typeof message === 'string' && message ? message.slice(0, 500) : 'Audio capture failed.');
  });

  on(IPC.audioEnded, (event, message) => {
    if (!fromMainWindow(event)) return;
    ctx.session.audioEnded(typeof message === 'string' && message ? message.slice(0, 500) : 'The audio source stopped.');
  });

  on(IPC.audioChunk, (event, pcm, level) => {
    if (!fromMainWindow(event)) return;
    const buffer = toBuffer(pcm);
    if (buffer) ctx.session.pushAudio(buffer);
    const value = finite(level, 1);
    if (value !== null) ctx.relayLevel(Math.max(0, value));
  });

  handle(IPC.overlayGet, () => ({ visible: ctx.windows.overlayVisible }));
  on(IPC.overlayToggle, () => ctx.windows.toggleOverlay());
  on(IPC.overlayHide, () => ctx.windows.hideOverlay());
  on(IPC.overlaySetInteractive, (_event, interactive) => {
    if (typeof interactive === 'boolean') ctx.windows.setOverlayInteractive(interactive);
  });
  on(IPC.overlayDragStart, () => ctx.windows.overlayDragStart());
  on(IPC.overlayDragMove, (_event, dx, dy) => {
    const x = finite(dx, 50_000);
    const y = finite(dy, 50_000);
    if (x !== null && y !== null) ctx.windows.overlayDragMove(x, y);
  });
  on(IPC.overlayResize, (_event, width, height) => {
    const w = finite(width, 10_000);
    const h = finite(height, 10_000);
    if (w !== null && h !== null) ctx.windows.overlayResize(w, h);
  });
  on(IPC.overlayResetPosition, () => ctx.windows.resetOverlayPosition());

  handle(IPC.hotkeysGet, () => ctx.hotkeys.status());

  on(IPC.openExternal, (_event, link) => {
    if (typeof link === 'string' && Object.hasOwn(EXTERNAL_LINKS, link)) {
      ctx.openExternal(EXTERNAL_LINKS[link as ExternalLink]);
    }
  });
  on(IPC.openLogs, () => ctx.openLogs());
}
