import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../src/main/log';
import { buildListenUrl, classifyHttpFailure, DeepgramTranscriber, deepgramHttpBase, testDeepgramKey, TranscriberError } from '../src/main/transcriber';
import type { TranscriberEvent, TranscriberOptions, TranscriberTiming } from '../src/main/transcriber';
import type { TranscriberState } from '../src/shared/types';
import { MockDeepgram } from './helpers/mock-deepgram';

const KEY = 'test-deepgram-key-0123456789';

interface Harness {
  transcriber: DeepgramTranscriber;
  events: TranscriberEvent[];
  states: TranscriberState[];
  errors: TranscriberError[];
}

const until = async (predicate: () => boolean, timeoutMs = 5_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

describe('buildListenUrl', () => {
  const base: TranscriberOptions = { apiKey: KEY, language: 'en', keyterms: ['Kafka', 'gRPC'], sampleRate: 16_000 };

  it('asks for streaming linear16 with interim results and endpointing', () => {
    const url = new URL(buildListenUrl(base));
    expect(`${url.protocol}//${url.host}${url.pathname}`).toBe('wss://api.deepgram.com/v1/listen');
    expect(Object.fromEntries([...url.searchParams].filter(([name]) => name !== 'keyterm'))).toEqual({
      model: 'nova-3',
      encoding: 'linear16',
      sample_rate: '16000',
      channels: '1',
      interim_results: 'true',
      smart_format: 'true',
      punctuate: 'true',
      endpointing: '500',
      utterance_end_ms: '1000',
      vad_events: 'true',
      language: 'en'
    });
    expect(url.searchParams.getAll('keyterm')).toEqual(['Kafka', 'gRPC']);
  });

  it('only sends key terms for English', () => {
    const url = new URL(buildListenUrl({ ...base, language: 'multi' }));
    expect(url.searchParams.getAll('keyterm')).toEqual([]);
    expect(url.searchParams.get('language')).toBe('multi');
  });

  it('maps HTTP failures to fatal and retryable errors', () => {
    expect(classifyHttpFailure(401, '')).toMatchObject({ code: 'auth', fatal: true });
    expect(classifyHttpFailure(402, '')).toMatchObject({ code: 'payment', fatal: true });
    expect(classifyHttpFailure(400, 'bad model')).toMatchObject({ code: 'bad-request', fatal: true, message: expect.stringContaining('bad model') });
    expect(classifyHttpFailure(429, '')).toMatchObject({ code: 'rate-limit', fatal: false });
    expect(classifyHttpFailure(503, '')).toMatchObject({ code: 'server', fatal: false });
  });

  it('derives the REST base from the listen URL', () => {
    expect(deepgramHttpBase(undefined)).toBe('https://api.deepgram.com');
    expect(deepgramHttpBase('ws://127.0.0.1:9000/v1/listen')).toBe('http://127.0.0.1:9000');
  });
});

describe('DeepgramTranscriber', () => {
  let mock: MockDeepgram;
  const harnesses: Harness[] = [];

  beforeEach(async () => {
    mock = await MockDeepgram.start({ apiKey: KEY });
  });

  afterEach(async () => {
    for (const harness of harnesses.splice(0)) await harness.transcriber.stop();
    await mock.close();
  });

  const create = (options: Partial<TranscriberOptions> = {}, timing: Partial<TranscriberTiming> = {}): Harness => {
    const harness: Harness = { events: [], states: [], errors: [], transcriber: null as unknown as DeepgramTranscriber };
    harness.transcriber = new DeepgramTranscriber(
      { apiKey: KEY, url: mock.url, language: 'en', keyterms: ['Kubernetes'], sampleRate: 16_000, ...options },
      {
        onEvent: (event) => harness.events.push(event),
        onState: (state) => harness.states.push(state),
        onError: (error) => harness.errors.push(error)
      },
      silentLogger,
      { backoffMs: 20, closeWaitMs: 500, ...timing }
    );
    harnesses.push(harness);
    return harness;
  };

  it('authenticates, streams audio and relays transcripts', async () => {
    const { transcriber, events, states } = create();
    await transcriber.start();
    const connection = await mock.waitForConnection();
    expect(connection.authorization).toBe(`Token ${KEY}`);
    expect(connection.params.get('sample_rate')).toBe('16000');
    expect(connection.params.getAll('keyterm')).toEqual(['Kubernetes']);
    expect(states).toEqual(['connecting', 'open']);

    transcriber.send(Buffer.alloc(3_200, 1));
    transcriber.send(Buffer.alloc(3_200, 2));
    await connection.waitFor(() => connection.audioBytes === 6_400);

    connection.sendResult('how would you', { isFinal: false });
    connection.sendResult('How would you scale this?', { isFinal: true, speechFinal: true });
    connection.sendUtteranceEnd();
    await until(() => events.length === 3);
    expect(events).toEqual([
      { type: 'result', transcript: 'how would you', isFinal: false, speechFinal: false, fromFinalize: false },
      { type: 'result', transcript: 'How would you scale this?', isFinal: true, speechFinal: true, fromFinalize: false },
      { type: 'utterance-end' }
    ]);
  });

  it('sends Finalize on demand and CloseStream on stop', async () => {
    const { transcriber, states } = create();
    await transcriber.start();
    const connection = await mock.waitForConnection();
    transcriber.finalize();
    await connection.waitFor(() => connection.controls.includes('Finalize'));
    await transcriber.stop();
    expect(connection.controls).toEqual(['Finalize', 'CloseStream']);
    expect(states.at(-1)).toBe('closed');
  });

  it('keeps an idle stream alive', async () => {
    const { transcriber } = create({}, { keepAliveMs: 300 });
    await transcriber.start();
    const connection = await mock.waitForConnection();
    await connection.waitFor(() => connection.controls.includes('KeepAlive'), 3_000);
  });

  it('fails start with a clear error when the key is rejected', async () => {
    const { transcriber, states } = create({ apiKey: 'wrong-key-0000000000' });
    const failure = await transcriber.start().then(
      () => null,
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(TranscriberError);
    expect(failure).toMatchObject({ code: 'auth', fatal: true });
    expect(states).toEqual(['connecting', 'closed']);
    expect(mock.connections).toHaveLength(0);
  });

  it('includes the server detail for rejected settings', async () => {
    mock.rejectStatus = 400;
    const { transcriber } = create();
    await expect(transcriber.start()).rejects.toMatchObject({
      code: 'bad-request',
      message: 'Deepgram rejected the stream settings: Rejected by mock.'
    });
  });

  it('reconnects after the server drops the stream', async () => {
    const { transcriber, states, errors } = create();
    await transcriber.start();
    const first = await mock.waitForConnection(1);
    first.socket.close(1011, 'mock failure');
    const second = await mock.waitForConnection(2);
    await until(() => states.at(-1) === 'open');
    expect(states).toEqual(['connecting', 'open', 'reconnecting', 'reconnecting', 'open']);
    expect(errors).toEqual([]);
    transcriber.send(Buffer.alloc(320));
    await second.waitFor(() => second.audioBytes === 320);
  });

  it('gives up after repeated reconnect failures', async () => {
    const { transcriber, states, errors } = create({}, { maxReconnects: 2, backoffMs: 10 });
    await transcriber.start();
    const first = await mock.waitForConnection(1);
    mock.rejectStatus = 503;
    first.socket.terminate();
    await until(() => errors.length === 1);
    expect(errors[0]).toMatchObject({ fatal: true, code: 'server' });
    expect(errors[0]?.message).toMatch(/^Lost the Deepgram connection\./);
    expect(states.at(-1)).toBe('closed');
    expect(mock.connections).toHaveLength(1);
  });

  it('stops cleanly while waiting to reconnect', async () => {
    const { transcriber, states } = create({}, { backoffMs: 5_000 });
    await transcriber.start();
    const first = await mock.waitForConnection(1);
    first.socket.terminate();
    await until(() => states.at(-1) === 'reconnecting');
    await transcriber.stop();
    expect(states.at(-1)).toBe('closed');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mock.connections).toHaveLength(1);
  });
});

describe('testDeepgramKey', () => {
  it('reports whether Deepgram accepts the key', async () => {
    const mock = await MockDeepgram.start({ apiKey: KEY });
    try {
      expect(await testDeepgramKey(KEY, mock.url)).toEqual({ ok: true, message: 'Deepgram accepted the key.' });
      expect(await testDeepgramKey('nope-nope-nope-nope', mock.url)).toEqual({ ok: false, message: 'Deepgram rejected this key.' });
    } finally {
      await mock.close();
    }
  });

  it('explains when Deepgram cannot be reached', async () => {
    const result = await testDeepgramKey(KEY, 'ws://127.0.0.1:9/v1/listen');
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/^Couldn't reach Deepgram/);
  });
});
