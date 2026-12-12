import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockAnthropic } from '../helpers/mock-anthropic';
import { dominantFrequency, MockDeepgram } from '../helpers/mock-deepgram';
import { writeSineWav } from '../helpers/wav';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SHOTS = join(ROOT, 'test-results');
const DEEPGRAM_KEY = 'e2e-deepgram-key-0123456789';
const ANTHROPIC_KEY = 'sk-ant-e2e-0123456789abcdef';
const HOTKEYS = [
  'CommandOrControl+Shift+Space',
  'CommandOrControl+Shift+L',
  'CommandOrControl+Shift+Enter',
  'CommandOrControl+Shift+I',
  'CommandOrControl+Shift+D'
];

interface WindowInfo {
  url: string;
  visible: boolean;
  onTop: boolean;
  focusable: boolean;
  bounds: { x: number; y: number; width: number; height: number };
}

async function windowFor(app: ElectronApplication, file: string): Promise<Page> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const page = app.windows().find((candidate) => candidate.url().endsWith(file));
    if (page) {
      await page.waitForLoadState('domcontentloaded');
      return page;
    }
    if (Date.now() > deadline) throw new Error(`No window loaded ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function windows(app: ElectronApplication): Promise<WindowInfo[]> {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((win) => ({
      url: win.webContents.getURL(),
      visible: win.isVisible(),
      onTop: win.isAlwaysOnTop(),
      focusable: win.isFocusable(),
      bounds: win.getBounds()
    }))
  );
}

async function overlayInfo(app: ElectronApplication): Promise<WindowInfo> {
  const info = (await windows(app)).find((win) => win.url.endsWith('overlay.html'));
  if (!info) throw new Error('Overlay window is missing');
  return info;
}

async function eventually(check: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('Condition was not met in time');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('Interview Copilot', () => {
  let deepgram: MockDeepgram;
  let anthropic: MockAnthropic;
  let app: ElectronApplication;
  let main: Page;
  let overlay: Page;
  let userData: string;
  const pageErrors: string[] = [];

  beforeAll(async () => {
    const work = mkdtempSync(join(tmpdir(), 'copilot-e2e-'));
    userData = join(work, 'user-data');
    const wav = join(work, 'tone.wav');
    writeSineWav(wav, { seconds: 30, frequency: 440, amplitude: 0.5 });
    mkdirSync(SHOTS, { recursive: true });

    deepgram = await MockDeepgram.start({ apiKey: DEEPGRAM_KEY });
    anthropic = await MockAnthropic.start(ANTHROPIC_KEY);

    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(process.env)) {
      if (value !== undefined && !name.startsWith('ANTHROPIC_') && !name.startsWith('DEEPGRAM_') && name !== 'ELECTRON_RENDERER_URL') {
        env[name] = value;
      }
    }
    Object.assign(env, {
      COPILOT_USER_DATA: userData,
      COPILOT_DEEPGRAM_URL: deepgram.url,
      ANTHROPIC_BASE_URL: anthropic.url,
      ANTHROPIC_CONFIG_DIR: join(work, 'anthropic-config'),
      DEEPGRAM_API_KEY: DEEPGRAM_KEY,
      ANTHROPIC_API_KEY: ANTHROPIC_KEY
    });

    const electronBinary = createRequire(import.meta.url)('electron') as string;
    const args = [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}`,
      ...(process.env.E2E_SCALE ? [`--force-device-scale-factor=${process.env.E2E_SCALE}`] : []),
      ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      ROOT
    ];
    app = await electron.launch({ executablePath: electronBinary, args, cwd: ROOT, env, timeout: 60_000 });
    main = await windowFor(app, 'index.html');
    overlay = await windowFor(app, 'overlay.html');
    for (const page of [main, overlay]) page.on('pageerror', (error) => pageErrors.push(`${page.url()}: ${error.message}`));
  });

  afterAll(async () => {
    await app?.close();
    await deepgram?.close();
    await anthropic?.close();
  });

  it('opens a main window and a hidden, always-on-top overlay', async () => {
    const info = await windows(app);
    const mainInfo = info.find((win) => win.url.endsWith('index.html'));
    expect(mainInfo?.bounds).toMatchObject({ width: 900, height: 650 });
    const overlayWindow = await overlayInfo(app);
    expect(overlayWindow).toMatchObject({ visible: false, onTop: true, focusable: false });
    expect(overlayWindow.bounds).toMatchObject({ width: 440, height: 320 });
    await main.getByRole('button', { name: 'Start listening' }).waitFor();
  });

  it('registers the global hotkeys', async () => {
    const registered = await app.evaluate(({ globalShortcut }, accelerators) => accelerators.map((accelerator) => globalShortcut.isRegistered(accelerator)), HOTKEYS);
    expect(registered).toEqual(HOTKEYS.map(() => true));
  });

  it('saves the profile and keeps keys out of the renderer', async () => {
    await main.getByRole('tab', { name: 'Profile' }).click();
    await main.getByPlaceholder('Senior backend engineer').fill('Backend engineer');
    await main.getByPlaceholder('Who you are talking to').fill('Acme Payments');
    await main.getByPlaceholder('Paste your resume as plain text.').fill('Five years on payment ledgers in Go. Led the Kafka migration.');
    await main.getByRole('button', { name: 'Save profile' }).click();
    await main.getByText('Saved', { exact: true }).waitFor();
    await main.getByRole('tab', { name: 'Live' }).click();

    const exposed = await main.evaluate(async () => JSON.stringify(await window.copilot.settings.get()));
    expect(exposed).not.toContain(DEEPGRAM_KEY);
    expect(exposed).not.toContain(ANTHROPIC_KEY);
    expect(await main.evaluate(() => typeof (window as unknown as { require?: unknown }).require)).toBe('undefined');
    expect(await main.evaluate(() => typeof (window as unknown as { process?: unknown }).process)).toBe('undefined');
  });

  it('captures audio as 16 kHz PCM and streams it to Deepgram', async () => {
    await main.getByRole('button', { name: 'Start listening' }).click();
    const connection = await deepgram.waitForConnection(1, 30_000);
    expect(connection.authorization).toBe(`Token ${DEEPGRAM_KEY}`);
    expect(connection.params.get('encoding')).toBe('linear16');
    expect(connection.params.get('sample_rate')).toBe('16000');
    await main.getByRole('button', { name: 'Stop listening' }).waitFor();

    await connection.waitFor(() => connection.audioBytes >= 16_000 * 2 * 3, 30_000);
    const samples = connection.pcm().subarray(16_000);
    let energy = 0;
    for (const sample of samples) energy += (sample / 32768) ** 2;
    const rms = Math.sqrt(energy / samples.length);
    expect(rms).toBeGreaterThan(0.05);
    expect(Math.abs(dominantFrequency(samples, 16_000) - 440)).toBeLessThan(15);

    await eventually(async () => (await overlayInfo(app)).visible);
  });

  it('streams an interview answer into the overlay', async () => {
    const answer = 'I pushed back on a rushed ledger migration, proposed a dual-write week, and we shipped with zero downtime.';
    anthropic.enqueue({ text: answer, chunkSize: 7, delayMs: 15 });
    deepgram.latest.sendResult('Tell me about a time you disagreed', { isFinal: false });
    await overlay.locator('.ov-heard', { hasText: 'Tell me about a time you disagreed' }).waitFor();
    deepgram.latest.sendResult('Tell me about a time you disagreed with your team.', { isFinal: true, speechFinal: true });

    await overlay.locator('.ov-answer', { hasText: answer }).waitFor({ timeout: 15_000 });
    await main.locator('.turn .turn-a', { hasText: answer }).waitFor();
    const request = await anthropic.waitForMessages(1);
    expect(request.body).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 300, stream: true });
    const system = JSON.stringify(request.body?.system);
    expect(system).toContain('Backend engineer');
    expect(system).toContain('Acme Payments');
    expect(JSON.stringify(request.body?.messages)).toContain('Tell me about a time you disagreed with your team.');
  });

  it('answers on demand by finalizing pending speech', async () => {
    await main.getByRole('button', { name: 'Clear' }).click();
    anthropic.enqueue({ text: 'Impatience with flaky tests, so I now fix them the day they show up.' });
    const connection = deepgram.latest;
    connection.sendResult('what is your biggest weakness', { isFinal: false });
    await overlay.locator('.ov-heard', { hasText: 'what is your biggest weakness' }).waitFor();
    await main.getByRole('button', { name: 'Answer now' }).click();
    await connection.waitFor(() => connection.controls.includes('Finalize'));
    connection.sendResult('What is your biggest weakness?', { isFinal: true, fromFinalize: true });
    await overlay.locator('.ov-answer', { hasText: 'flaky tests' }).waitFor({ timeout: 15_000 });
  });

  it('labels debate answers and colors the overlay border', async () => {
    await main.getByRole('button', { name: 'Clear' }).click();
    await main.getByRole('radio', { name: 'Debate' }).click();
    await overlay.locator('.ov-mode', { hasText: /debate/i }).waitFor();
    anthropic.enqueue({ text: 'INTERRUPT: That survey only covered fully remote teams, so it says nothing about hybrid ones.', chunkSize: 5, delayMs: 10 });
    deepgram.latest.sendResult('Every survey shows remote work kills productivity.', { isFinal: true, speechFinal: true });

    await overlay.locator('.overlay.kind-interrupt .ov-answer', { hasText: 'That survey only covered' }).waitFor({ timeout: 15_000 });
    const answerText = await overlay.locator('.ov-answer').innerText();
    expect(answerText).toMatch(/^INTERRUPT/);
    expect(answerText).not.toContain('INTERRUPT:');
    const border = (): Promise<string> => overlay.locator('.overlay').evaluate((element) => getComputedStyle(element).borderTopColor);
    await eventually(async () => (await border()) === 'rgb(239, 68, 68)', 3_000);
    const request = anthropic.messageRequests.at(-1);
    expect(JSON.stringify(request?.body?.system)).toContain('INTERRUPT');

    await main.screenshot({ path: join(SHOTS, 'main-window.png') });
    await overlay.screenshot({ path: join(SHOTS, 'overlay.png'), omitBackground: true });
  });

  it('toggles the overlay from the main window', async () => {
    await main.getByRole('button', { name: 'Hide overlay' }).click();
    await eventually(async () => !(await overlayInfo(app)).visible);
    await main.getByRole('button', { name: 'Show overlay' }).click();
    await eventually(async () => (await overlayInfo(app)).visible);
    const overlayFocused = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((win) => win.webContents.getURL().endsWith('overlay.html') && win.isFocused())
    );
    expect(overlayFocused).toBe(false);
  });

  it('keeps running in the tray when the main window is closed', async () => {
    const connection = deepgram.latest;
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((win) => win.webContents.getURL().endsWith('index.html'))
        ?.close();
    });
    await eventually(async () => {
      const info = await windows(app);
      return info.some((win) => win.url.endsWith('index.html') && !win.visible);
    });
    expect((await overlayInfo(app)).visible).toBe(true);
    expect(connection.controls).not.toContain('CloseStream');

    anthropic.enqueue({ text: 'WAIT: Let them finish, then ask which teams the survey covered.' });
    connection.sendResult('And the numbers are only getting worse every year.', { isFinal: true, speechFinal: true });
    await overlay.locator('.overlay.kind-wait .ov-answer', { hasText: 'Let them finish' }).waitFor({ timeout: 15_000 });

    await app.evaluate(({ app: electronApp }) => {
      electronApp.emit('second-instance');
    });
    await eventually(async () => (await windows(app)).some((win) => win.url.endsWith('index.html') && win.visible));
  });

  it('stops listening and closes the stream', async () => {
    const connection = deepgram.latest;
    await main.getByRole('button', { name: 'Stop listening' }).click();
    await main.getByRole('button', { name: 'Start listening' }).waitFor();
    expect(connection.controls).toContain('CloseStream');
  });

  it('logged no renderer errors', async () => {
    const log = join(userData, 'logs', 'main.log');
    expect(existsSync(log)).toBe(true);
    const lines = readFileSync(log, 'utf8').split('\n');
    expect(lines.filter((line) => /renderer (error|warning)|failed to load|exited/.test(line))).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
