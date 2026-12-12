import { BrowserWindow, screen } from 'electron';
import type { NativeImage, Rectangle, WebContents } from 'electron';
import { join } from 'node:path';
import type { Logger } from './log';
import type { Bounds, SettingsStore } from './settings';

export const OVERLAY_LIMITS = { width: 440, height: 320, minWidth: 300, minHeight: 150, maxWidth: 1000, maxHeight: 900 } as const;
const MAIN_SIZE = { width: 900, height: 650, minWidth: 760, minHeight: 540 } as const;
const EDGE_MARGIN = 24;

export function defaultOverlayBounds(workArea: Rectangle): Bounds {
  return {
    x: workArea.x + workArea.width - OVERLAY_LIMITS.width - EDGE_MARGIN,
    y: workArea.y + EDGE_MARGIN,
    width: OVERLAY_LIMITS.width,
    height: OVERLAY_LIMITS.height
  };
}

export function clampOverlaySize(width: number, height: number): { width: number; height: number } {
  return {
    width: Math.round(Math.min(OVERLAY_LIMITS.maxWidth, Math.max(OVERLAY_LIMITS.minWidth, width))),
    height: Math.round(Math.min(OVERLAY_LIMITS.maxHeight, Math.max(OVERLAY_LIMITS.minHeight, height)))
  };
}

export function isOnSomeDisplay(bounds: Bounds, workAreas: readonly Rectangle[]): boolean {
  return workAreas.some((area) => {
    const width = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
    const height = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
    return width >= 80 && height >= 40;
  });
}

export interface WindowDeps {
  preload: string;
  rendererUrl: string | undefined;
  rendererDir: string;
  settings: SettingsStore;
  logger: Logger;
  clickThrough: boolean;
  icon: NativeImage | undefined;
  onOverlayVisibility(visible: boolean): void;
  onMainRendererGone(): void;
}

export class WindowManager {
  main: BrowserWindow | null = null;
  overlay: BrowserWindow | null = null;
  private dragOrigin: Rectangle | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private interactive = false;
  private quitting = false;
  hideOnClose = false;

  constructor(private readonly deps: WindowDeps) {}

  owns(contents: WebContents | null | undefined): boolean {
    if (!contents || contents.isDestroyed()) return false;
    return [this.main, this.overlay].some(
      (win) => win !== null && !win.isDestroyed() && win.webContents.id === contents.id
    );
  }

  isMainContents(contents: WebContents): boolean {
    return this.main !== null && !this.main.isDestroyed() && this.main.webContents.id === contents.id;
  }

  private webPreferences(extra: Electron.WebPreferences = {}): Electron.WebPreferences {
    return {
      preload: this.deps.preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
      ...extra
    };
  }

  private load(win: BrowserWindow, page: 'index' | 'overlay'): void {
    const loading = this.deps.rendererUrl
      ? win.loadURL(`${this.deps.rendererUrl}/${page}.html`)
      : win.loadFile(join(this.deps.rendererDir, `${page}.html`));
    loading.catch((error: unknown) => this.deps.logger.error(`failed to load ${page} page`, error));
  }

  private logConsole(win: BrowserWindow, name: string): void {
    win.webContents.on('console-message', (event) => {
      if (event.level !== 'error' && event.level !== 'warning') return;
      this.deps.logger.warn(`${name} renderer ${event.level}`, `${event.message} (${event.sourceId}:${event.lineNumber})`);
    });
  }

  createMain(): BrowserWindow {
    const win = new BrowserWindow({
      width: MAIN_SIZE.width,
      height: MAIN_SIZE.height,
      minWidth: MAIN_SIZE.minWidth,
      minHeight: MAIN_SIZE.minHeight,
      show: false,
      title: 'Interview Copilot',
      backgroundColor: '#0a0a0a',
      autoHideMenuBar: true,
      ...(this.deps.icon ? { icon: this.deps.icon } : {}),
      webPreferences: this.webPreferences({ autoplayPolicy: 'no-user-gesture-required', spellcheck: false })
    });
    win.setContentProtection(this.deps.settings.prefs.hideFromCapture);
    win.once('ready-to-show', () => win.show());
    win.on('close', (event) => {
      if (this.quitting || !this.hideOnClose) return;
      event.preventDefault();
      win.hide();
    });
    win.on('closed', () => {
      this.main = null;
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      this.deps.logger.error('main window renderer exited', details);
      this.deps.onMainRendererGone();
      if (details.reason !== 'clean-exit' && !win.isDestroyed()) win.reload();
    });
    this.logConsole(win, 'main');
    this.load(win, 'index');
    this.main = win;
    return win;
  }

  private initialOverlayBounds(): Bounds {
    const saved = this.deps.settings.overlayBounds;
    const areas = screen.getAllDisplays().map((display) => display.workArea);
    if (saved && isOnSomeDisplay(saved, areas)) return { ...saved, ...clampOverlaySize(saved.width, saved.height) };
    return defaultOverlayBounds(screen.getPrimaryDisplay().workArea);
  }

  createOverlay(): BrowserWindow {
    const bounds = this.initialOverlayBounds();
    const win = new BrowserWindow({
      ...bounds,
      minWidth: OVERLAY_LIMITS.minWidth,
      minHeight: OVERLAY_LIMITS.minHeight,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      acceptFirstMouse: true,
      backgroundColor: '#00000000',
      title: 'Interview Copilot overlay',
      webPreferences: this.webPreferences({ spellcheck: false })
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    if (process.platform !== 'win32') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setContentProtection(this.deps.settings.prefs.hideFromCapture);
    if (this.deps.clickThrough) win.setIgnoreMouseEvents(true, { forward: true });
    this.interactive = !this.deps.clickThrough;
    win.on('show', () => this.deps.onOverlayVisibility(true));
    win.on('hide', () => this.deps.onOverlayVisibility(false));
    win.on('closed', () => {
      this.overlay = null;
      this.deps.onOverlayVisibility(false);
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      this.deps.logger.error('overlay renderer exited', details);
      if (details.reason !== 'clean-exit' && !win.isDestroyed()) win.reload();
    });
    this.logConsole(win, 'overlay');
    this.load(win, 'overlay');
    this.overlay = win;
    return win;
  }

  private ensureOverlay(): BrowserWindow {
    if (this.overlay && !this.overlay.isDestroyed()) return this.overlay;
    return this.createOverlay();
  }

  get overlayVisible(): boolean {
    return this.overlay !== null && !this.overlay.isDestroyed() && this.overlay.isVisible();
  }

  showOverlay(): void {
    const win = this.ensureOverlay();
    if (win.isVisible()) return;
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
  }

  hideOverlay(): void {
    const win = this.overlay;
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    this.setOverlayInteractive(false);
    win.hide();
  }

  toggleOverlay(): void {
    if (this.overlayVisible) this.hideOverlay();
    else this.showOverlay();
  }

  setOverlayInteractive(on: boolean): void {
    const win = this.overlay;
    if (!win || win.isDestroyed() || !this.deps.clickThrough || this.interactive === on) return;
    this.interactive = on;
    if (on) win.setIgnoreMouseEvents(false);
    else win.setIgnoreMouseEvents(true, { forward: true });
  }

  overlayDragStart(): void {
    const win = this.overlay;
    this.dragOrigin = win && !win.isDestroyed() ? win.getBounds() : null;
  }

  overlayDragMove(dx: number, dy: number): void {
    const win = this.overlay;
    const origin = this.dragOrigin;
    if (!win || win.isDestroyed() || !origin) return;
    win.setPosition(Math.round(origin.x + dx), Math.round(origin.y + dy));
    this.scheduleBoundsSave();
  }

  overlayResize(width: number, height: number): void {
    const win = this.overlay;
    if (!win || win.isDestroyed()) return;
    const current = win.getBounds();
    win.setBounds({ x: current.x, y: current.y, ...clampOverlaySize(width, height) });
    this.scheduleBoundsSave();
  }

  resetOverlayPosition(): void {
    const win = this.overlay;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      this.deps.settings.saveOverlayBounds(null);
    } catch (error) {
      this.deps.logger.warn('could not reset overlay bounds', error);
    }
    if (win && !win.isDestroyed()) win.setBounds(defaultOverlayBounds(screen.getPrimaryDisplay().workArea));
  }

  private scheduleBoundsSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const win = this.overlay;
      if (!win || win.isDestroyed()) return;
      try {
        this.deps.settings.saveOverlayBounds(win.getBounds());
      } catch (error) {
        this.deps.logger.warn('could not save overlay bounds', error);
      }
    }, 400);
  }

  applyCaptureProtection(enabled: boolean): void {
    for (const win of [this.main, this.overlay]) {
      if (win && !win.isDestroyed()) win.setContentProtection(enabled);
    }
  }

  broadcast(channel: string, payload: unknown): void {
    for (const win of [this.main, this.overlay]) {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload);
    }
  }

  sendToMain(channel: string, payload: unknown): boolean {
    const win = this.main;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false;
    win.webContents.send(channel, payload);
    return true;
  }

  focusMain(): void {
    const win = this.main;
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  prepareQuit(): void {
    this.quitting = true;
  }

  isMainVisible(): boolean {
    return this.main !== null && !this.main.isDestroyed() && this.main.isVisible();
  }

  dispose(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      const win = this.overlay;
      if (win && !win.isDestroyed()) {
        try {
          this.deps.settings.saveOverlayBounds(win.getBounds());
        } catch (error) {
          this.deps.logger.warn('could not save overlay bounds', error);
        }
      }
    }
  }
}
