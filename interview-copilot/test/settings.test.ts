import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../src/main/log';
import { FONT_SIZE, LIMITS, maskKey, mergePreferences, sanitizeKeyterms, SettingsStore, validateKey, defaultPreferences } from '../src/main/settings';
import type { SecretCodec } from '../src/main/settings';
import type { EncryptionStatus } from '../src/shared/types';

function fakeCodec(status: EncryptionStatus = 'os'): SecretCodec {
  return {
    status: () => status,
    encrypt: (plain) => Buffer.from(`sealed:${[...plain].reverse().join('')}`, 'utf8'),
    decrypt: (sealed) => {
      const text = sealed.toString('utf8');
      if (!text.startsWith('sealed:')) throw new Error('bad ciphertext');
      return [...text.slice('sealed:'.length)].reverse().join('');
    }
  };
}

const DEEPGRAM_KEY = '0123456789abcdef0123456789abcdef01234567';
const ANTHROPIC_KEY = 'sk-ant-api03-test-key-value-1234567890';

describe('SettingsStore', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'copilot-settings-'));
    file = join(dir, 'settings.json');
  });

  const store = (env: Record<string, string> = {}, codec = fakeCodec()): SettingsStore => {
    const instance = new SettingsStore(file, codec, 'win32', env, silentLogger);
    instance.load();
    return instance;
  };

  it('starts with defaults when nothing is saved', () => {
    const settings = store();
    expect(settings.profile).toEqual({ role: '', company: '', resume: '', notes: '' });
    expect(settings.prefs).toEqual(defaultPreferences('win32'));
    expect(settings.prefs.audioSource).toBe('system');
    expect(settings.overlayBounds).toBeNull();
    expect(settings.keyStatus('deepgram')).toEqual({ set: false, hint: '', source: 'none' });
  });

  it('round-trips profile, preferences and overlay bounds', () => {
    const first = store();
    first.saveProfile({ role: '  Staff engineer ', company: 'Acme', resume: 'r'.repeat(LIMITS.resume + 50), notes: 'n', extra: 1 });
    first.savePrefs({ mode: 'debate', model: 'claude-sonnet-5-5', language: 'multi', overlayFontSize: 99, keyterms: 'Go, go, Rust' });
    first.saveOverlayBounds({ x: 10, y: 20, width: 500, height: 300 });

    const second = store();
    expect(second.profile.role).toBe('Staff engineer');
    expect(second.profile.resume).toHaveLength(LIMITS.resume);
    expect(second.prefs).toMatchObject({ mode: 'debate', model: 'claude-sonnet-5-5', language: 'multi', overlayFontSize: FONT_SIZE.max });
    expect(second.prefs.keyterms).toEqual(['Go', 'Rust']);
    expect(second.overlayBounds).toEqual({ x: 10, y: 20, width: 500, height: 300 });
  });

  it('encrypts keys at rest and only exposes a masked hint', () => {
    const settings = store();
    settings.setKey('deepgram', `  ${DEEPGRAM_KEY}  `);
    settings.setKey('anthropic', ANTHROPIC_KEY);
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain(DEEPGRAM_KEY);
    expect(raw).not.toContain(ANTHROPIC_KEY);
    expect(store().getKey('deepgram')).toBe(DEEPGRAM_KEY);
    const status = settings.publicSettings({ systemAudioSupported: true, clickThroughSupported: true, dataDir: dir });
    expect(status.keys.deepgram).toEqual({ set: true, hint: maskKey(DEEPGRAM_KEY), source: 'saved' });
    expect(JSON.stringify(status)).not.toContain(DEEPGRAM_KEY);
    expect(JSON.stringify(status)).not.toContain(ANTHROPIC_KEY);
  });

  it('falls back to environment keys and prefers saved ones', () => {
    const settings = store({ DEEPGRAM_API_KEY: 'env-deepgram-key-123456' });
    expect(settings.getKey('deepgram')).toBe('env-deepgram-key-123456');
    expect(settings.keyStatus('deepgram').source).toBe('env');
    settings.setKey('deepgram', DEEPGRAM_KEY);
    expect(settings.getKey('deepgram')).toBe(DEEPGRAM_KEY);
    settings.clearKey('deepgram');
    expect(settings.getKey('deepgram')).toBe('env-deepgram-key-123456');
  });

  it('stores keys as plain text only when encryption is unavailable', () => {
    const settings = store({}, fakeCodec('unavailable'));
    settings.setKey('deepgram', DEEPGRAM_KEY);
    expect(JSON.parse(readFileSync(file, 'utf8')).keys.deepgram.enc).toBe('plain');
    expect(store({}, fakeCodec('unavailable')).getKey('deepgram')).toBe(DEEPGRAM_KEY);
  });

  it('treats keys that no longer decrypt as missing', () => {
    store().setKey('deepgram', DEEPGRAM_KEY);
    const broken: SecretCodec = { ...fakeCodec(), decrypt: () => { throw new Error('keychain changed'); } };
    expect(store({}, broken).getKey('deepgram')).toBeNull();
  });

  it('backs up a corrupt file and starts fresh', () => {
    writeFileSync(file, '{ not json');
    const settings = store();
    expect(settings.prefs.mode).toBe('interview');
    expect(readdirSync(dir).some((name) => name.startsWith('settings.json.corrupt-'))).toBe(true);
  });
});

describe('validation helpers', () => {
  it('rejects malformed keys', () => {
    expect(() => validateKey('short')).toThrow(/too short/);
    expect(() => validateKey('has spaces in the middle of it')).toThrow(/spaces/);
    expect(() => validateKey(42)).toThrow(/text/);
    expect(validateKey(` ${DEEPGRAM_KEY}\n`)).toBe(DEEPGRAM_KEY);
  });

  it('ignores unknown or invalid preference values', () => {
    const base = defaultPreferences('darwin');
    const next = mergePreferences(base, { mode: 'karaoke', model: 'gpt', language: 'xx', audioSource: 'http://evil', overlayFontSize: 'big', hideFromCapture: 'no' });
    expect(next).toEqual(base);
    expect(mergePreferences(base, { audioSource: 'device:abc', audioSourceLabel: 'BlackHole 2ch' })).toMatchObject({
      audioSource: 'device:abc',
      audioSourceLabel: 'BlackHole 2ch'
    });
    expect(mergePreferences(base, { overlayFontSize: 3 }).overlayFontSize).toBe(FONT_SIZE.min);
  });

  it('dedupes and caps key terms', () => {
    const many = Array.from({ length: 80 }, (_, index) => `term${index}`);
    expect(sanitizeKeyterms(many)).toHaveLength(LIMITS.keyterms);
    expect(sanitizeKeyterms(['  Acme  Corp ', 'acme corp', '', 7])).toEqual(['Acme Corp']);
  });
});
