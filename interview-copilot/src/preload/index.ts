import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { CopilotApi, Unsubscribe } from '../shared/api';
import { IPC } from '../shared/ipc';

function subscribe<T>(channel: string, listener: (payload: T) => void): Unsubscribe {
  const wrapped = (_event: IpcRendererEvent, payload: T): void => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const api: CopilotApi = {
  platform: process.platform,
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    saveProfile: (profile) => ipcRenderer.invoke(IPC.settingsSaveProfile, profile),
    savePrefs: (prefs) => ipcRenderer.invoke(IPC.settingsSavePrefs, prefs),
    setKey: (name, value) => ipcRenderer.invoke(IPC.settingsSetKey, name, value),
    clearKey: (name) => ipcRenderer.invoke(IPC.settingsClearKey, name),
    testKey: (name) => ipcRenderer.invoke(IPC.settingsTestKey, name),
    onChange: (listener) => subscribe(IPC.settingsChanged, listener)
  },
  session: {
    get: () => ipcRenderer.invoke(IPC.sessionGet),
    start: () => ipcRenderer.invoke(IPC.sessionStart),
    stop: () => ipcRenderer.invoke(IPC.sessionStop),
    answerNow: () => ipcRenderer.send(IPC.sessionAnswerNow),
    setMode: (mode) => ipcRenderer.send(IPC.sessionSetMode, mode),
    clear: () => ipcRenderer.send(IPC.sessionClear),
    onState: (listener) => subscribe(IPC.sessionState, listener)
  },
  audio: {
    onCommand: (listener) => subscribe(IPC.audioCommand, listener),
    started: (requestId, label) => ipcRenderer.send(IPC.audioStarted, requestId, label),
    failed: (requestId, message) => ipcRenderer.send(IPC.audioFailed, requestId, message),
    ended: (message) => ipcRenderer.send(IPC.audioEnded, message),
    chunk: (pcm, level) => ipcRenderer.send(IPC.audioChunk, pcm, level),
    onLevel: (listener) => subscribe(IPC.audioLevel, listener)
  },
  overlay: {
    get: () => ipcRenderer.invoke(IPC.overlayGet),
    toggle: () => ipcRenderer.send(IPC.overlayToggle),
    hide: () => ipcRenderer.send(IPC.overlayHide),
    setInteractive: (interactive) => ipcRenderer.send(IPC.overlaySetInteractive, interactive),
    dragStart: () => ipcRenderer.send(IPC.overlayDragStart),
    dragMove: (dx, dy) => ipcRenderer.send(IPC.overlayDragMove, dx, dy),
    resize: (width, height) => ipcRenderer.send(IPC.overlayResize, width, height),
    resetPosition: () => ipcRenderer.send(IPC.overlayResetPosition),
    onState: (listener) => subscribe(IPC.overlayState, listener)
  },
  hotkeys: {
    get: () => ipcRenderer.invoke(IPC.hotkeysGet)
  },
  app: {
    onToast: (listener) => subscribe(IPC.toast, listener),
    openExternal: (link) => ipcRenderer.send(IPC.openExternal, link),
    openLogs: () => ipcRenderer.send(IPC.openLogs)
  }
};

contextBridge.exposeInMainWorld('copilot', api);
