import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnswerError } from '../src/main/answer-engine';
import type { AnswerEngine, AnswerRequest, AnswerResult } from '../src/main/answer-engine';
import { silentLogger } from '../src/main/log';
import { defaultPreferences } from '../src/main/settings';
import { FINALIZE_TIMEOUT_MS, MERGE_WINDOW_MS, Session } from '../src/main/session';
import type { AudioSource, SessionDeps } from '../src/main/session';
import { TranscriberError } from '../src/main/transcriber';
import type { Transcriber, TranscriberHandlers, TranscriberOptions } from '../src/main/transcriber';
import type { Preferences, SessionSnapshot, ToastLevel } from '../src/shared/types';

class FakeTranscriber implements Transcriber {
  sent: Buffer[] = [];
  finalized = 0;
  stopped = false;
  failStart: TranscriberError | null = null;

  constructor(
    readonly options: TranscriberOptions,
    readonly handlers: TranscriberHandlers
  ) {}

  async start(): Promise<void> {
    if (this.failStart) throw this.failStart;
    this.handlers.onState('open');
  }

  send(pcm: Buffer): void {
    this.sent.push(pcm);
  }

  finalize(): void {
    this.finalized += 1;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.handlers.onState('closed');
  }

  say(transcript: string, flags: { final?: boolean; speechFinal?: boolean; fromFinalize?: boolean } = {}): void {
    this.handlers.onEvent({
      type: 'result',
      transcript,
      isFinal: flags.final ?? false,
      speechFinal: flags.speechFinal ?? false,
      fromFinalize: flags.fromFinalize ?? false
    });
  }

  ask(question: string): void {
    this.say(question, { final: true, speechFinal: true });
  }
}

interface Pending {
  request: AnswerRequest;
  onText: (delta: string) => void;
  resolve: (result: AnswerResult) => void;
  reject: (error: unknown) => void;
  signal: AbortSignal;
}

class FakeEngine implements AnswerEngine {
  pending: Pending[] = [];

  stream(request: AnswerRequest, onText: (delta: string) => void, signal: AbortSignal): Promise<AnswerResult> {
    return new Promise<AnswerResult>((resolve, reject) => {
      const entry: Pending = { request, onText, resolve, reject, signal };
      signal.addEventListener('abort', () => reject(new AnswerError('Cancelled.', 'aborted')));
      this.pending.push(entry);
    });
  }

  get last(): Pending {
    const entry = this.pending.at(-1);
    if (!entry) throw new Error('no request');
    return entry;
  }

  reply(text: string, options: { refused?: boolean; index?: number } = {}): void {
    const entry = options.index === undefined ? this.last : this.pending[options.index]!;
    for (const word of text.split(/(?<= )/)) entry.onText(word);
    entry.resolve({ text, stopReason: options.refused ? 'refusal' : 'end_turn', refused: options.refused ?? false });
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('Session', () => {
  let prefs: Preferences;
  let transcribers: FakeTranscriber[];
  let engine: FakeEngine;
  let audio: AudioSource & { started: string[]; stops: number; fail: Error | null };
  let toasts: Array<{ level: ToastLevel; message: string }>;
  let states: SessionSnapshot[];
  let clock: number;
  let deepgramKey: string | null;
  let session: Session;
  let listening: boolean[];

  const transcriber = (): FakeTranscriber => transcribers.at(-1)!;
  const snapshot = (): SessionSnapshot => session.snapshot();

  beforeEach(() => {
    vi.useFakeTimers();
    prefs = { ...defaultPreferences('win32'), keyterms: ['Kafka'] };
    transcribers = [];
    engine = new FakeEngine();
    toasts = [];
    states = [];
    listening = [];
    clock = 1_000_000;
    deepgramKey = 'dg-key';
    audio = {
      started: [],
      stops: 0,
      fail: null,
      async start(source: string) {
        if (this.fail) throw this.fail;
        this.started.push(source);
        return { label: 'Speakers (loopback)' };
      },
      stop() {
        this.stops += 1;
      }
    };
    const deps: SessionDeps = {
      profile: () => ({ role: 'Backend engineer', company: 'Acme', resume: 'Built a Kafka pipeline.', notes: '' }),
      prefs: () => prefs,
      setMode: (mode) => {
        prefs = { ...prefs, mode };
      },
      deepgramKey: () => deepgramKey,
      createTranscriber: (options, handlers) => {
        const fake = new FakeTranscriber(options, handlers);
        transcribers.push(fake);
        return fake;
      },
      engine,
      audio,
      onState: (state) => states.push(state),
      onToast: (level, message) => toasts.push({ level, message }),
      onListeningChange: (value) => listening.push(value),
      logger: silentLogger,
      now: () => clock
    };
    session = new Session(deps);
  });

  afterEach(async () => {
    await session.dispose();
    vi.useRealTimers();
  });

  it('starts the transcriber and audio, then reports listening', async () => {
    await session.start();
    expect(transcriber().options).toMatchObject({ apiKey: 'dg-key', language: 'en', keyterms: ['Kafka'], sampleRate: 16_000 });
    expect(audio.started).toEqual(['system']);
    expect(snapshot()).toMatchObject({ status: 'listening', transcriber: 'open', audioLabel: 'Speakers (loopback)' });
    expect(listening).toEqual([true]);
    session.pushAudio(Buffer.alloc(3200));
    expect(transcriber().sent).toHaveLength(1);
  });

  it('refuses to start without a Deepgram key', async () => {
    deepgramKey = null;
    await session.start();
    expect(transcribers).toHaveLength(0);
    expect(snapshot().status).toBe('idle');
    expect(toasts[0]).toMatchObject({ level: 'error', message: expect.stringContaining('Deepgram') });
  });

  it('cleans up when audio capture fails to start', async () => {
    audio.fail = new Error('The selected audio input was not found.');
    await session.start();
    expect(transcriber().stopped).toBe(true);
    expect(snapshot().status).toBe('idle');
    expect(toasts.at(-1)?.message).toBe('The selected audio input was not found.');
  });

  it('reports a rejected Deepgram key at start', async () => {
    const original = transcribers;
    session = new Session({
      ...((session as unknown as { deps: SessionDeps }).deps),
      createTranscriber: (options, handlers) => {
        const fake = new FakeTranscriber(options, handlers);
        fake.failStart = new TranscriberError('Deepgram rejected the API key. Check it in Settings.', 'auth', true);
        original.push(fake);
        return fake;
      }
    });
    await session.start();
    expect(snapshot().status).toBe('idle');
    expect(toasts.at(-1)?.message).toContain('rejected the API key');
  });

  it('streams an answer for a finished question', async () => {
    await session.start();
    transcriber().say('tell me about');
    expect(snapshot().interim).toBe('tell me about');
    transcriber().ask('Tell me about a project you led.');
    expect(engine.pending).toHaveLength(1);
    const request = engine.last.request;
    expect(request.model).toBe('claude-haiku-5-5');
    expect(request.system).toContain('Backend engineer');
    expect(request.messages).toEqual([{ role: 'user', content: '<transcript>\nTell me about a project you led.\n</transcript>' }]);
    expect(snapshot().turns[0]).toMatchObject({ status: 'streaming', question: 'Tell me about a project you led.' });

    engine.reply('I led the move of our billing events onto Kafka.');
    await flush();
    expect(snapshot().turns[0]).toMatchObject({ status: 'done', answer: 'I led the move of our billing events onto Kafka.', kind: 'answer' });
    expect(snapshot().turns[0]?.firstTokenMs).toBe(0);
    expect(snapshot().interim).toBe('');
  });

  it('skips filler but answers when asked explicitly', async () => {
    await session.start();
    transcriber().ask('Okay, thank you.');
    expect(engine.pending).toHaveLength(0);
    transcriber().say('Okay, thank you.', { final: true });
    session.answerNow();
    expect(engine.pending).toHaveLength(1);
  });

  it('labels debate answers', async () => {
    prefs = { ...prefs, mode: 'debate' };
    await session.start();
    transcriber().ask('Remote work kills productivity, every study shows it.');
    expect(engine.last.request.system).toContain('INTERRUPT');
    engine.last.onText('INTER');
    expect(snapshot().turns[0]).toMatchObject({ answer: '', kind: 'answer' });
    engine.last.onText('RUPT: Not every study.');
    expect(snapshot().turns[0]).toMatchObject({ answer: 'Not every study.', kind: 'interrupt' });
    engine.last.resolve({ text: 'INTERRUPT: Not every study.', stopReason: 'end_turn', refused: false });
    await flush();
    expect(snapshot().turns[0]).toMatchObject({ status: 'done', kind: 'interrupt', mode: 'debate' });
  });

  it('merges a follow-up fragment into the previous question', async () => {
    await session.start();
    transcriber().ask('So walk me through');
    const first = engine.last;
    clock += MERGE_WINDOW_MS - 1_000;
    transcriber().ask('how you would design a rate limiter.');
    expect(first.signal.aborted).toBe(true);
    expect(engine.pending).toHaveLength(2);
    expect(engine.last.request.messages.at(-1)?.content).toContain('So walk me through how you would design a rate limiter.');
    expect(snapshot().turns).toHaveLength(1);
    engine.reply('I would use a token bucket per client.');
    await flush();
    expect(snapshot().turns[0]).toMatchObject({ status: 'done', answer: 'I would use a token bucket per client.' });
  });

  it('starts a new turn after the merge window and sends history', async () => {
    await session.start();
    transcriber().ask('What is your strongest language?');
    engine.reply('Go, mostly for backend services.');
    await flush();
    clock += MERGE_WINDOW_MS + 1;
    transcriber().ask('Why Go over Rust?');
    expect(snapshot().turns).toHaveLength(2);
    expect(engine.last.request.messages).toEqual([
      { role: 'user', content: '<transcript>\nWhat is your strongest language?\n</transcript>' },
      { role: 'assistant', content: 'Go, mostly for backend services.' },
      { role: 'user', content: '<transcript>\nWhy Go over Rust?\n</transcript>' }
    ]);
  });

  it('answer now finalizes pending speech and falls back to a local flush', async () => {
    await session.start();
    transcriber().say('what is a mutex');
    session.answerNow();
    expect(transcriber().finalized).toBe(1);
    expect(engine.pending).toHaveLength(0);
    transcriber().say('What is a mutex?', { final: true, fromFinalize: true });
    expect(engine.pending).toHaveLength(1);
    expect(engine.last.request.messages.at(-1)?.content).toContain('What is a mutex?');

    engine.reply('A lock that lets one thread in at a time.');
    await flush();
    clock += MERGE_WINDOW_MS + 1;
    transcriber().say('and a semaphore');
    session.answerNow();
    vi.advanceTimersByTime(FINALIZE_TIMEOUT_MS + 10);
    expect(engine.pending).toHaveLength(2);
    expect(engine.last.request.messages.at(-1)?.content).toContain('and a semaphore');
  });

  it('answer now with nothing pending re-answers the last question', async () => {
    await session.start();
    transcriber().ask('Why do you want this job?');
    engine.reply('Because I like hard infrastructure problems.');
    await flush();
    session.answerNow();
    expect(engine.pending).toHaveLength(2);
    expect(snapshot().turns).toHaveLength(1);
    expect(snapshot().turns[0]?.status).toBe('streaming');
  });

  it('shows engine failures on the turn and as a toast', async () => {
    await session.start();
    transcriber().ask('Describe a conflict with a coworker.');
    engine.last.reject(new AnswerError('Anthropic rate limit reached. Wait a moment and try again.', 'rate-limit'));
    await flush();
    expect(snapshot().turns[0]).toMatchObject({ status: 'error', error: 'Anthropic rate limit reached. Wait a moment and try again.' });
    expect(toasts.at(-1)).toMatchObject({ level: 'error' });
  });

  it('marks refusals without crashing', async () => {
    await session.start();
    transcriber().ask('Something the model will not answer.');
    engine.reply('', { refused: true });
    await flush();
    expect(snapshot().turns[0]).toMatchObject({ status: 'error', error: 'The model declined to answer this one.' });
    expect(toasts.at(-1)?.level).toBe('warning');
  });

  it('stops when the transcriber gives up', async () => {
    await session.start();
    transcriber().handlers.onError(new TranscriberError('Lost the Deepgram connection.', 'network', true));
    await vi.runAllTimersAsync();
    expect(snapshot().status).toBe('idle');
    expect(audio.stops).toBeGreaterThan(0);
    expect(toasts.at(-1)?.message).toBe('Lost the Deepgram connection.');
  });

  it('stops when the audio source ends', async () => {
    await session.start();
    session.audioEnded('The audio source stopped.');
    await vi.runAllTimersAsync();
    expect(snapshot().status).toBe('idle');
    expect(transcriber().stopped).toBe(true);
    expect(listening).toEqual([true, false]);
  });

  it('toggles, switches mode and clears', async () => {
    await session.toggle();
    expect(snapshot().status).toBe('listening');
    session.setMode('debate');
    expect(snapshot().mode).toBe('debate');
    transcriber().ask('Taxes should be higher.');
    session.clear();
    expect(snapshot().turns).toEqual([]);
    await session.toggle();
    expect(snapshot().status).toBe('idle');
    expect(states.some((state) => state.status === 'stopping')).toBe(true);
  });
});
