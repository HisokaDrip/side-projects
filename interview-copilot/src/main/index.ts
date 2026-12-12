import { app, globalShortcut, Menu, nativeImage, safeStorage, session as electronSession, shell, systemPreferences, Tray } from 'electron';
import type { NativeImage, WebContents } from 'electron';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../shared/ipc';
import type { KeyName, KeyTestResult, Preferences, PublicSettings, Toast, ToastLevel } from '../shared/types';
import { AudioBridge } from './audio-bridge';
import { HotkeyManager } from './hotkeys';
import { registerIpc } from './ipc';
import { ClaudeAnswerEngine } from './answer-engine';
import { createFileLogger } from './log';
import { installMediaHandlers } from './media';
import { Session } from './session';
import { SettingsStore } from './settings';
import type { SecretCodec } from './settings';
import { DeepgramTranscriber, testDeepgramKey } from './transcriber';
import { WindowManager } from './windows';

const userDataOverride = process.env.COPILOT_USER_DATA;
if (userDataOverride) app.setPath('userData', resolve(userDataOverride));

const rendererUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const rendererDir = join(__dirname, '../renderer');
const preloadPath = join(__dirname, '../preload/index.js');
const deepgramUrl = process.env.COPILOT_DEEPGRAM_URL || undefined;
const platform = process.platform;
const clickThrough = platform === 'win32' || platform === 'darwin';

if (platform === 'win32') app.setAppUserModelId('com.hisokadrip.interviewcopilot');

let tray: Tray | null = null;

function loadIcon(): NativeImage | undefined {
  const file = app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(app.getAppPath(), 'build', 'icon.png');
  const image = nativeImage.createFromPath(file);
  return image.isEmpty() ? undefined : image;
}

function safeStorageCodec(): SecretCodec {
  return {
    status: () => {
      if (!safeStorage.isEncryptionAvailable()) return 'unavailable';
      if (platform === 'linux') {
        const backend = safeStorage.getSelectedStorageBackend();
        return backend === 'basic_text' || backend === 'unknown' ? 'basic' : 'os';
      }
      return 'os';
    },
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (sealed) => safeStorage.decryptString(sealed)
  };
}

function isAppUrl(url: string): boolean {
  try {
    if (rendererUrl) return url.startsWith(`${new URL(rendererUrl).origin}/`);
    const parsed = new URL(url);
    if (parsed.protocol !== 'file:') return false;
    const target = fileURLToPath(parsed);
    const root = rendererDir + sep;
    return platform === 'win32' ? target.toLowerCase().startsWith(root.toLowerCase()) : target.startsWith(root);
  } catch {
    return false;
  }
}

function bootstrap(): void {
  const logger = createFileLogger(join(app.getPath('userData'), 'logs'), !app.isPackaged);
  logger.info('starting', { version: app.getVersion(), platform, electron: process.versions.electron });

  const settings = new SettingsStore(
    join(app.getPath('userData'), 'settings.json'),
    safeStorageCodec(),
    platform,
    process.env,
    logger
  );
  settings.load();

  let toastId = 0;
  let windows: WindowManager | null = null;

  const toast = (level: ToastLevel, message: string): void => {
    const payload: Toast = { id: ++toastId, level, message };
    if (level === 'error') logger.warn(`toast: ${message}`);
    windows?.broadcast(IPC.toast, payload);
  };

  process.on('uncaughtException', (error) => {
    logger.error('uncaught exception', error);
    toast('error', `Unexpected error: ${error.message}`);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled rejection', reason instanceof Error ? reason : String(reason));
  });

  const publicSettings = (): PublicSettings =>
    settings.publicSettings({
      systemAudioSupported: platform === 'win32',
      clickThroughSupported: clickThrough,
      dataDir: app.getPath('userData')
    });

  const engine = new ClaudeAnswerEngine(() => settings.getKey('anthropic'));

  let session: Session | null = null;

  const audio = new AudioBridge(
    (command) => windows?.sendToMain(IPC.audioCommand, command) ?? false,
    async (source) => {
      if (source === 'system' && platform !== 'win32') {
        throw new Error('System audio capture is built in on Windows only. Choose an input device such as BlackHole in Settings.');
      }
      if (platform === 'darwin' && source !== 'system' && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
        const granted = await systemPreferences.askForMediaAccess('microphone');
        if (!granted) {
          throw new Error('Audio input access is off for Interview Copilot. Turn it on in System Settings > Privacy & Security > Microphone.');
        }
      }
    }
  );

  const appIcon = loadIcon();
  windows = new WindowManager({
    preload: preloadPath,
    rendererUrl,
    rendererDir,
    settings,
    logger,
    clickThrough,
    icon: appIcon,
    onOverlayVisibility: (visible) => windows?.broadcast(IPC.overlayState, { visible }),
    onMainRendererGone: () => session?.audioEnded('The capture window stopped unexpectedly. Start listening again.')
  });
  const windowManager = windows;

  session = new Session({
    profile: () => settings.profile,
    prefs: () => settings.prefs,
    setMode: (mode) => {
      settings.savePrefs({ mode });
    },
    deepgramKey: () => settings.getKey('deepgram'),
    deepgramUrl,
    createTranscriber: (options, handlers) => new DeepgramTranscriber(options, handlers, logger),
    engine,
    audio,
    onState: (snapshot) => windowManager.broadcast(IPC.sessionState, snapshot),
    onToast: toast,
    onListeningChange: (listening) => {
      if (listening) windowManager.showOverlay();
    },
    logger
  });
  const activeSession = session;

  electronSession.defaultSession.setSpellCheckerEnabled(false);
  installMediaHandlers(electronSession.defaultSession, (contents: WebContents | null | undefined) => windowManager.owns(contents), logger);

  const broadcastSettings = (): void => windowManager.broadcast(IPC.settingsChanged, publicSettings());

  const settingsChanged = (previous: Preferences): void => {
    const next = settings.prefs;
    if (next.hideFromCapture !== previous.hideFromCapture) windowManager.applyCaptureProtection(next.hideFromCapture);
    broadcastSettings();
    activeSession.refresh();
  };

  const setMode = (mode: Preferences['mode']): void => {
    const previous = settings.prefs;
    activeSession.setMode(mode);
    settingsChanged(previous);
  };

  const hotkeys = new HotkeyManager(
    globalShortcut,
    {
      toggleOverlay: () => windowManager.toggleOverlay(),
      toggleListening: () => void activeSession.toggle(),
      answerNow: () => activeSession.answerNow(),
      modeInterview: () => setMode('interview'),
      modeDebate: () => setMode('debate')
    },
    logger
  );

  const testKey = async (name: KeyName): Promise<KeyTestResult> => {
    if (name === 'deepgram') {
      const key = settings.getKey('deepgram');
      if (!key) return { ok: false, message: 'No Deepgram key saved yet.' };
      return testDeepgramKey(key, deepgramUrl);
    }
    return engine.testCredentials(settings.prefs.model);
  };

  registerIpc({
    windows: windowManager,
    settings,
    session: activeSession,
    audio,
    hotkeys,
    logger,
    publicSettings,
    settingsChanged,
    testKey,
    relayLevel: (level) => windowManager.broadcast(IPC.audioLevel, level),
    openExternal: (url) => {
      shell.openExternal(url).catch((error: unknown) => logger.warn('could not open link', error));
    },
    openLogs: () => {
      shell.openPath(join(app.getPath('userData'), 'logs')).catch((error: unknown) => logger.warn('could not open logs', error));
    }
  });

  if (platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else {
    Menu.setApplicationMenu(null);
  }

  hotkeys.registerAll();
  const main = windowManager.createMain();
  const overlay = windowManager.createOverlay();

  if (!app.isPackaged) {
    for (const win of [main, overlay]) {
      win.webContents.on('before-input-event', (_event, input) => {
        if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
      });
    }
  }

  if (appIcon) {
    try {
      tray = new Tray(appIcon.resize({ width: platform === 'darwin' ? 18 : 16, height: platform === 'darwin' ? 18 : 16 }));
      tray.setToolTip('Interview Copilot');
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: 'Open Interview Copilot', click: () => windowManager.focusMain() },
          { label: 'Start or stop listening', click: () => void activeSession.toggle() },
          { label: 'Show or hide overlay', click: () => windowManager.toggleOverlay() },
          { type: 'separator' },
          { label: 'Quit', click: () => app.quit() }
        ])
      );
      tray.on('click', () => windowManager.focusMain());
      windowManager.hideOnClose = true;
    } catch (error) {
      logger.warn('tray is not available, closing the window will quit', error);
    }
  }

  app.on('second-instance', () => windowManager.focusMain());
  app.on('activate', () => windowManager.focusMain());
  app.on('before-quit', () => {
    windowManager.prepareQuit();
    windowManager.dispose();
  });
  app.on('will-quit', () => {
    tray?.destroy();
    tray = null;
    hotkeys.dispose();
    globalShortcut.unregisterAll();
    void activeSession.dispose();
  });
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

app.on('window-all-closed', () => app.quit());

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app
    .whenReady()
    .then(bootstrap)
    .catch((error: unknown) => {
      process.stderr.write(`Interview Copilot failed to start: ${String(error)}\n`);
      app.exit(1);
    });
}
