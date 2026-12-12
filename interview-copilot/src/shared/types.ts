export type Mode = 'interview' | 'debate';

export const MODELS = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Fastest replies' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Stronger reasoning, a little slower' }
] as const;

export type ModelChoice = (typeof MODELS)[number]['id'];

export const LANGUAGES = [
  { id: 'en', label: 'English' },
  { id: 'multi', label: 'Multilingual (auto-detect)' },
  { id: 'es', label: 'Spanish' },
  { id: 'fr', label: 'French' },
  { id: 'de', label: 'German' },
  { id: 'hi', label: 'Hindi' },
  { id: 'pt', label: 'Portuguese' },
  { id: 'it', label: 'Italian' },
  { id: 'nl', label: 'Dutch' },
  { id: 'ja', label: 'Japanese' }
] as const;

export type KeyName = 'deepgram' | 'anthropic';

export interface Profile {
  role: string;
  company: string;
  resume: string;
  notes: string;
}

export interface Preferences {
  mode: Mode;
  model: ModelChoice;
  language: string;
  audioSource: string;
  audioSourceLabel: string;
  keyterms: string[];
  overlayFontSize: number;
  hideFromCapture: boolean;
}

export interface KeyStatus {
  set: boolean;
  hint: string;
  source: 'saved' | 'env' | 'none';
}

export type EncryptionStatus = 'os' | 'basic' | 'unavailable';

export interface PublicSettings {
  profile: Profile;
  prefs: Preferences;
  keys: Record<KeyName, KeyStatus>;
  encryption: EncryptionStatus;
  platform: string;
  systemAudioSupported: boolean;
  clickThroughSupported: boolean;
  dataDir: string;
}

export interface KeyTestResult {
  ok: boolean;
  message: string;
}

export type SessionStatus = 'idle' | 'starting' | 'listening' | 'stopping';
export type TranscriberState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';
export type AnswerKind = 'answer' | 'interrupt' | 'wait';
export type TurnStatus = 'streaming' | 'done' | 'error' | 'cancelled';

export interface Turn {
  id: number;
  question: string;
  answer: string;
  kind: AnswerKind;
  status: TurnStatus;
  mode: Mode;
  error?: string;
  startedAt: number;
  firstTokenMs?: number;
}

export interface SessionSnapshot {
  status: SessionStatus;
  transcriber: TranscriberState;
  mode: Mode;
  model: ModelChoice;
  interim: string;
  turns: Turn[];
  audioLabel: string;
}

export type ToastLevel = 'error' | 'warning' | 'info';

export interface Toast {
  id: number;
  level: ToastLevel;
  message: string;
}

export type HotkeyAction = 'toggleOverlay' | 'toggleListening' | 'answerNow' | 'modeInterview' | 'modeDebate';

export interface HotkeyStatus {
  action: HotkeyAction;
  accelerator: string;
  label: string;
  registered: boolean;
}

export type AudioCommand = { type: 'start'; source: string; requestId: number } | { type: 'stop' };

export interface OverlayState {
  visible: boolean;
}
