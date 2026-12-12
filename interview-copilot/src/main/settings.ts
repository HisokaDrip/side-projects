import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from './log';
import { LANGUAGES, MODELS } from '../shared/types';
import type {
  EncryptionStatus,
  KeyName,
  KeyStatus,
  ModelChoice,
  Preferences,
  Profile,
  PublicSettings
} from '../shared/types';

export interface SecretCodec {
  status(): EncryptionStatus;
  encrypt(plain: string): Buffer;
  decrypt(sealed: Buffer): string;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SealedSecret {
  v: 1;
  enc: 'os' | 'plain';
  data: string;
}

interface StoredSettings {
  version: 1;
  profile: Profile;
  prefs: Preferences;
  overlayBounds: Bounds | null;
  keys: Partial<Record<KeyName, SealedSecret>>;
}

export const LIMITS = {
  role: 200,
  company: 200,
  resume: 30_000,
  notes: 10_000,
  keyterm: 60,
  keyterms: 50,
  key: 400,
  audioSource: 1_000,
  audioLabel: 200
} as const;

export const FONT_SIZE = { min: 12, max: 24, default: 16 } as const;

const ENV_KEYS: Record<KeyName, string> = {
  deepgram: 'DEEPGRAM_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY'
};

export function defaultProfile(): Profile {
  return { role: '', company: '', resume: '', notes: '' };
}

export function defaultPreferences(platform: string): Preferences {
  return {
    mode: 'interview',
    model: 'claude-haiku-5-5',
    language: 'en',
    audioSource: platform === 'win32' ? 'system' : 'device:default',
    audioSourceLabel: platform === 'win32' ? 'System audio' : 'Default input device',
    keyterms: [],
    overlayFontSize: FONT_SIZE.default,
    hideFromCapture: true
  };
}

export class SettingsError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const normalized = value.replace(/\r\n/g, '\n').replace(/\u0000/g, '').trim();
  return normalized.length > max ? normalized.slice(0, max) : normalized;
}

function isModel(value: unknown): value is ModelChoice {
  return MODELS.some((model) => model.id === value);
}

function isLanguage(value: unknown): value is string {
  return LANGUAGES.some((language) => language.id === value);
}

export function sanitizeProfile(input: unknown): Profile {
  const source = isRecord(input) ? input : {};
  return {
    role: text(source.role, LIMITS.role),
    company: text(source.company, LIMITS.company),
    resume: text(source.resume, LIMITS.resume),
    notes: text(source.notes, LIMITS.notes)
  };
}

export function sanitizeKeyterms(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : typeof input === 'string' ? input.split(',') : [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const item of raw) {
    const term = text(item, LIMITS.keyterm).replace(/\s+/g, ' ');
    const key = term.toLowerCase();
    if (!term || seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
    if (terms.length >= LIMITS.keyterms) break;
  }
  return terms;
}

export function mergePreferences(current: Preferences, input: unknown): Preferences {
  if (!isRecord(input)) return current;
  const next: Preferences = { ...current, keyterms: [...current.keyterms] };
  if (input.mode === 'interview' || input.mode === 'debate') next.mode = input.mode;
  if (isModel(input.model)) next.model = input.model;
  if (isLanguage(input.language)) next.language = input.language;
  if (typeof input.audioSource === 'string') {
    const source = text(input.audioSource, LIMITS.audioSource);
    if (source === 'system' || source.startsWith('device:')) {
      next.audioSource = source;
      next.audioSourceLabel = text(input.audioSourceLabel, LIMITS.audioLabel, source === 'system' ? 'System audio' : 'Input device');
    }
  }
  if ('keyterms' in input) next.keyterms = sanitizeKeyterms(input.keyterms);
  if (typeof input.overlayFontSize === 'number' && Number.isFinite(input.overlayFontSize)) {
    next.overlayFontSize = Math.min(FONT_SIZE.max, Math.max(FONT_SIZE.min, Math.round(input.overlayFontSize)));
  }
  if (typeof input.hideFromCapture === 'boolean') next.hideFromCapture = input.hideFromCapture;
  return next;
}

function sanitizeBounds(input: unknown): Bounds | null {
  if (!isRecord(input)) return null;
  const values = [input.x, input.y, input.width, input.height];
  if (!values.every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  const [x, y, width, height] = values as number[];
  if (width! < 100 || height! < 80 || width! > 4000 || height! > 4000) return null;
  return { x: Math.round(x!), y: Math.round(y!), width: Math.round(width!), height: Math.round(height!) };
}

function sanitizeSecret(input: unknown): SealedSecret | undefined {
  if (!isRecord(input)) return undefined;
  if (input.v !== 1 || (input.enc !== 'os' && input.enc !== 'plain') || typeof input.data !== 'string') return undefined;
  return { v: 1, enc: input.enc, data: input.data };
}

export function validateKey(value: unknown): string {
  if (typeof value !== 'string') throw new SettingsError('The key must be text.');
  const key = value.trim();
  if (key.length < 16) throw new SettingsError('That key looks too short. Paste the whole key.');
  if (key.length > LIMITS.key) throw new SettingsError('That key is too long.');
  if (!/^[\x21-\x7e]+$/.test(key)) throw new SettingsError('Keys cannot contain spaces or special characters.');
  return key;
}

export function maskKey(key: string): string {
  return `••••${key.slice(-4)}`;
}

export class SettingsStore {
  private data: StoredSettings;

  constructor(
    private readonly file: string,
    private readonly codec: SecretCodec,
    private readonly platform: string,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly logger: Logger
  ) {
    this.data = this.defaults();
  }

  private defaults(): StoredSettings {
    return {
      version: 1,
      profile: defaultProfile(),
      prefs: defaultPreferences(this.platform),
      overlayBounds: null,
      keys: {}
    };
  }

  load(): void {
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.logger.warn('settings unreadable', error);
      this.data = this.defaults();
      return;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) throw new SettingsError('settings root is not an object');
      const keys: Partial<Record<KeyName, SealedSecret>> = {};
      const storedKeys = isRecord(parsed.keys) ? parsed.keys : {};
      for (const name of ['deepgram', 'anthropic'] as const) {
        const secret = sanitizeSecret(storedKeys[name]);
        if (secret) keys[name] = secret;
      }
      this.data = {
        version: 1,
        profile: sanitizeProfile(parsed.profile),
        prefs: mergePreferences(defaultPreferences(this.platform), parsed.prefs),
        overlayBounds: sanitizeBounds(parsed.overlayBounds),
        keys
      };
    } catch (error) {
      this.logger.error('settings file is corrupt, starting fresh', error);
      try {
        renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch (renameError) {
        this.logger.warn('could not back up corrupt settings', renameError);
      }
      this.data = this.defaults();
    }
  }

  private persist(): void {
    const tmp = `${this.file}.tmp`;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.file);
  }

  get profile(): Profile {
    return { ...this.data.profile };
  }

  get prefs(): Preferences {
    return { ...this.data.prefs, keyterms: [...this.data.prefs.keyterms] };
  }

  get overlayBounds(): Bounds | null {
    return this.data.overlayBounds ? { ...this.data.overlayBounds } : null;
  }

  saveProfile(input: unknown): Profile {
    this.data.profile = sanitizeProfile(input);
    this.persist();
    return this.profile;
  }

  savePrefs(input: unknown): Preferences {
    this.data.prefs = mergePreferences(this.data.prefs, input);
    this.persist();
    return this.prefs;
  }

  saveOverlayBounds(bounds: Bounds | null): void {
    this.data.overlayBounds = bounds ? sanitizeBounds(bounds) : null;
    this.persist();
  }

  setKey(name: KeyName, value: unknown): void {
    const key = validateKey(value);
    const status = this.codec.status();
    const sealed: SealedSecret =
      status === 'unavailable'
        ? { v: 1, enc: 'plain', data: Buffer.from(key, 'utf8').toString('base64') }
        : { v: 1, enc: 'os', data: this.codec.encrypt(key).toString('base64') };
    this.data.keys[name] = sealed;
    this.persist();
  }

  clearKey(name: KeyName): void {
    delete this.data.keys[name];
    this.persist();
  }

  private savedKey(name: KeyName): string | null {
    const sealed = this.data.keys[name];
    if (!sealed) return null;
    try {
      const buffer = Buffer.from(sealed.data, 'base64');
      const key = sealed.enc === 'os' ? this.codec.decrypt(buffer) : buffer.toString('utf8');
      return key.length > 0 ? key : null;
    } catch (error) {
      this.logger.warn(`saved ${name} key could not be decrypted`, error);
      return null;
    }
  }

  getKey(name: KeyName): string | null {
    const saved = this.savedKey(name);
    if (saved) return saved;
    const fromEnv = this.env[ENV_KEYS[name]]?.trim();
    return fromEnv ? fromEnv : null;
  }

  keyStatus(name: KeyName): KeyStatus {
    const saved = this.savedKey(name);
    if (saved) return { set: true, hint: maskKey(saved), source: 'saved' };
    const fromEnv = this.env[ENV_KEYS[name]]?.trim();
    if (fromEnv) return { set: true, hint: maskKey(fromEnv), source: 'env' };
    return { set: false, hint: '', source: 'none' };
  }

  publicSettings(extra: Pick<PublicSettings, 'systemAudioSupported' | 'clickThroughSupported' | 'dataDir'>): PublicSettings {
    return {
      profile: this.profile,
      prefs: this.prefs,
      keys: { deepgram: this.keyStatus('deepgram'), anthropic: this.keyStatus('anthropic') },
      encryption: this.codec.status(),
      platform: this.platform,
      ...extra
    };
  }
}
