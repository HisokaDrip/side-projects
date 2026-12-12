import type { ExternalLink } from './ipc';
import type {
  AudioCommand,
  HotkeyStatus,
  KeyName,
  KeyTestResult,
  Mode,
  OverlayState,
  Preferences,
  Profile,
  PublicSettings,
  SessionSnapshot,
  Toast
} from './types';

export type Unsubscribe = () => void;

export interface CopilotApi {
  platform: string;
  settings: {
    get(): Promise<PublicSettings>;
    saveProfile(profile: Profile): Promise<PublicSettings>;
    savePrefs(prefs: Partial<Preferences>): Promise<PublicSettings>;
    setKey(name: KeyName, value: string): Promise<PublicSettings>;
    clearKey(name: KeyName): Promise<PublicSettings>;
    testKey(name: KeyName): Promise<KeyTestResult>;
    onChange(listener: (settings: PublicSettings) => void): Unsubscribe;
  };
  session: {
    get(): Promise<SessionSnapshot>;
    start(): Promise<void>;
    stop(): Promise<void>;
    answerNow(): void;
    setMode(mode: Mode): void;
    clear(): void;
    onState(listener: (snapshot: SessionSnapshot) => void): Unsubscribe;
  };
  audio: {
    onCommand(listener: (command: AudioCommand) => void): Unsubscribe;
    started(requestId: number, label: string): void;
    failed(requestId: number, message: string): void;
    ended(message: string): void;
    chunk(pcm: ArrayBuffer, level: number): void;
    onLevel(listener: (level: number) => void): Unsubscribe;
  };
  overlay: {
    get(): Promise<OverlayState>;
    toggle(): void;
    hide(): void;
    setInteractive(interactive: boolean): void;
    dragStart(): void;
    dragMove(dx: number, dy: number): void;
    resize(width: number, height: number): void;
    resetPosition(): void;
    onState(listener: (state: OverlayState) => void): Unsubscribe;
  };
  hotkeys: {
    get(): Promise<HotkeyStatus[]>;
  };
  app: {
    onToast(listener: (toast: Toast) => void): Unsubscribe;
    openExternal(link: ExternalLink): void;
    openLogs(): void;
  };
}
