import WebSocket from 'ws';
import type { IncomingMessage } from 'node:http';
import type { TranscriberState } from '../shared/types';
import type { TranscriptResult } from '../shared/utterance';
import type { Logger } from './log';

export const DEEPGRAM_LISTEN_URL = 'wss://api.deepgram.com/v1/listen';

export interface TranscriberOptions {
  apiKey: string;
  url?: string;
  model?: string;
  language: string;
  keyterms: readonly string[];
  sampleRate: number;
  endpointingMs?: number;
  utteranceEndMs?: number;
}

export type TranscriberEvent =
  | ({ type: 'result' } & TranscriptResult)
  | { type: 'utterance-end' }
  | { type: 'speech-started' };

export type TranscriberErrorCode = 'auth' | 'payment' | 'bad-request' | 'rate-limit' | 'server' | 'network' | 'closed';

export class TranscriberError extends Error {
  constructor(
    message: string,
    readonly code: TranscriberErrorCode,
    readonly fatal: boolean
  ) {
    super(message);
    this.name = 'TranscriberError';
  }
}

export interface TranscriberHandlers {
  onEvent(event: TranscriberEvent): void;
  onState(state: TranscriberState): void;
  onError(error: TranscriberError): void;
}

export interface Transcriber {
  start(): Promise<void>;
  send(pcm: Buffer): void;
  finalize(): void;
  stop(): Promise<void>;
}

export type TranscriberFactory = (options: TranscriberOptions, handlers: TranscriberHandlers) => Transcriber;

export interface TranscriberTiming {
  handshakeMs: number;
  keepAliveMs: number;
  maxReconnects: number;
  backoffMs: number;
  closeWaitMs: number;
}

const DEFAULT_TIMING: TranscriberTiming = {
  handshakeMs: 10_000,
  keepAliveMs: 4_000,
  maxReconnects: 5,
  backoffMs: 500,
  closeWaitMs: 3_000
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function buildListenUrl(options: TranscriberOptions): string {
  const url = new URL(options.url ?? DEEPGRAM_LISTEN_URL);
  const params = url.searchParams;
  params.set('model', options.model ?? 'nova-3');
  params.set('encoding', 'linear16');
  params.set('sample_rate', String(options.sampleRate));
  params.set('channels', '1');
  params.set('interim_results', 'true');
  params.set('smart_format', 'true');
  params.set('punctuate', 'true');
  params.set('endpointing', String(options.endpointingMs ?? 500));
  params.set('utterance_end_ms', String(options.utteranceEndMs ?? 1000));
  params.set('vad_events', 'true');
  params.set('language', options.language);
  if (options.language.startsWith('en')) {
    for (const term of options.keyterms) params.append('keyterm', term);
  }
  return url.toString();
}

function errorDetail(body: string, header: string | string[] | undefined): string {
  if (typeof header === 'string' && header.trim()) return header.trim();
  try {
    const parsed: unknown = JSON.parse(body);
    if (isRecord(parsed)) {
      for (const field of ['err_msg', 'message', 'description']) {
        const value = parsed[field];
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
    }
  } catch {
    return body.trim().slice(0, 200);
  }
  return '';
}

export function classifyHttpFailure(status: number, detail: string): TranscriberError {
  if (status === 401 || status === 403) {
    return new TranscriberError('Deepgram rejected the API key. Check it in Settings.', 'auth', true);
  }
  if (status === 402) {
    return new TranscriberError('Deepgram says the account has run out of credit.', 'payment', true);
  }
  if (status === 400) {
    return new TranscriberError(`Deepgram rejected the stream settings${detail ? `: ${detail}` : '.'}`, 'bad-request', true);
  }
  if (status === 429) {
    return new TranscriberError('Deepgram is rate limiting this key.', 'rate-limit', false);
  }
  return new TranscriberError(`Deepgram returned HTTP ${status}${detail ? `: ${detail}` : ''}.`, 'server', status < 500);
}

function describeClose(code: number, reason: string, lastError: Error | null): TranscriberError {
  if (lastError) {
    const errno = (lastError as NodeJS.ErrnoException).code;
    if (errno === 'ENOTFOUND' || errno === 'EAI_AGAIN' || errno === 'ECONNREFUSED' || errno === 'ECONNRESET' || errno === 'ETIMEDOUT') {
      return new TranscriberError(`Can't reach Deepgram (${errno}). Check your internet connection.`, 'network', false);
    }
    if (/handshake has timed out/i.test(lastError.message)) {
      return new TranscriberError('Connecting to Deepgram timed out.', 'network', false);
    }
  }
  if (code === 1008 && /DATA-0000/.test(reason)) {
    return new TranscriberError('Deepgram closed the stream because no audio arrived.', 'closed', false);
  }
  if (code === 1011) {
    return new TranscriberError(`Deepgram had an internal error${reason ? ` (${reason})` : ''}.`, 'server', false);
  }
  return new TranscriberError(`The Deepgram connection closed (code ${code}${reason ? `, ${reason}` : ''}).`, 'closed', false);
}

interface PendingStart {
  resolve: () => void;
  reject: (error: TranscriberError) => void;
}

export class DeepgramTranscriber implements Transcriber {
  private ws: WebSocket | null = null;
  private stopping = false;
  private attempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private lastSentAt = 0;
  private readonly timing: TranscriberTiming;

  constructor(
    private readonly options: TranscriberOptions,
    private readonly handlers: TranscriberHandlers,
    private readonly logger: Logger,
    timing: Partial<TranscriberTiming> = {}
  ) {
    this.timing = { ...DEFAULT_TIMING, ...timing };
  }

  start(): Promise<void> {
    this.stopping = false;
    this.attempts = 0;
    return new Promise<void>((resolve, reject) => this.connect({ resolve, reject }));
  }

  send(pcm: Buffer): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(pcm, (error) => {
      if (error) this.logger.warn('deepgram send failed', error.message);
    });
    this.lastSentAt = Date.now();
  }

  finalize(): void {
    this.sendControl('Finalize');
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopKeepAlive();
    const ws = this.ws;
    if (!ws) {
      this.handlers.onState('closed');
      return;
    }
    if (ws.readyState === WebSocket.OPEN) {
      this.sendControl('CloseStream');
      await waitForClose(ws, this.timing.closeWaitMs);
    }
    if (ws.readyState !== WebSocket.CLOSED) {
      ws.terminate();
      await waitForClose(ws, 1_000);
    }
  }

  private sendControl(type: 'KeepAlive' | 'Finalize' | 'CloseStream'): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type }), (error) => {
      if (error) this.logger.warn(`deepgram ${type} failed`, error.message);
    });
  }

  private connect(pending?: PendingStart): void {
    this.handlers.onState(pending ? 'connecting' : 'reconnecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(buildListenUrl(this.options), {
        headers: { Authorization: `Token ${this.options.apiKey}` },
        handshakeTimeout: this.timing.handshakeMs
      });
    } catch (error) {
      const failure = new TranscriberError(`Could not open a Deepgram connection: ${(error as Error).message}`, 'network', true);
      this.handlers.onState('closed');
      if (pending) pending.reject(failure);
      else this.handlers.onError(failure);
      return;
    }
    this.ws = ws;

    let opened = false;
    let failure: TranscriberError | null = null;
    let lastError: Error | null = null;

    ws.on('open', () => {
      opened = true;
      this.attempts = 0;
      this.lastSentAt = Date.now();
      this.handlers.onState('open');
      this.startKeepAlive();
      pending?.resolve();
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      this.handleMessage(Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8'));
    });

    ws.on('unexpected-response', (_request, response: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let settled = false;
      const settle = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        failure = classifyHttpFailure(response.statusCode ?? 0, errorDetail(Buffer.concat(chunks).toString('utf8'), response.headers['dg-error']));
        ws.terminate();
      };
      const timer = setTimeout(settle, 1_000);
      response.on('data', (chunk: Buffer) => {
        if (size < 4_096) chunks.push(chunk);
        size += chunk.length;
      });
      response.on('end', settle);
      response.on('error', settle);
    });

    ws.on('error', (error) => {
      lastError = error;
      this.logger.warn('deepgram socket error', error.message);
    });

    ws.on('close', (code, reasonBuffer) => {
      this.stopKeepAlive();
      if (this.ws === ws) this.ws = null;
      if (this.stopping) {
        this.handlers.onState('closed');
        return;
      }
      const reason = reasonBuffer.toString('utf8');
      const cause = failure ?? describeClose(code, reason, lastError);
      this.logger.warn('deepgram connection closed', { code, reason, opened, cause: cause.code });
      if (!opened && pending) {
        this.handlers.onState('closed');
        pending.reject(cause);
        return;
      }
      if (cause.fatal) {
        this.handlers.onState('closed');
        this.handlers.onError(cause);
        return;
      }
      this.scheduleReconnect(cause);
    });
  }

  private scheduleReconnect(cause: TranscriberError): void {
    if (this.attempts >= this.timing.maxReconnects) {
      this.handlers.onState('closed');
      this.handlers.onError(new TranscriberError(`Lost the Deepgram connection. ${cause.message}`, cause.code, true));
      return;
    }
    const delay = this.timing.backoffMs * 2 ** this.attempts;
    this.attempts += 1;
    this.handlers.onState('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopping) this.connect();
    }, delay);
  }

  private startKeepAlive(): void {
    this.stopKeepAlive();
    const interval = Math.max(250, Math.floor(this.timing.keepAliveMs / 2));
    this.keepAliveTimer = setInterval(() => {
      if (Date.now() - this.lastSentAt >= this.timing.keepAliveMs) {
        this.sendControl('KeepAlive');
        this.lastSentAt = Date.now();
      }
    }, interval);
  }

  private stopKeepAlive(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  private handleMessage(raw: string): void {
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      this.logger.warn('deepgram sent a message that is not JSON');
      return;
    }
    if (!isRecord(message)) return;
    try {
      switch (message.type) {
        case 'Results': {
          const channel = isRecord(message.channel) ? message.channel : null;
          const alternatives = channel && Array.isArray(channel.alternatives) ? channel.alternatives : [];
          const best: unknown = alternatives[0];
          const transcript = isRecord(best) && typeof best.transcript === 'string' ? best.transcript : '';
          this.handlers.onEvent({
            type: 'result',
            transcript,
            isFinal: message.is_final === true,
            speechFinal: message.speech_final === true,
            fromFinalize: message.from_finalize === true
          });
          break;
        }
        case 'UtteranceEnd':
          this.handlers.onEvent({ type: 'utterance-end' });
          break;
        case 'SpeechStarted':
          this.handlers.onEvent({ type: 'speech-started' });
          break;
        case 'Error':
          this.logger.warn('deepgram reported an error', { description: message.description, message: message.message });
          break;
        default:
          break;
      }
    } catch (error) {
      this.logger.error('transcript handler failed', error);
    }
  }
}

function waitForClose(ws: WebSocket, timeoutMs: number): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    ws.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export function deepgramHttpBase(listenUrl: string | undefined): string {
  const url = new URL(listenUrl ?? DEEPGRAM_LISTEN_URL);
  url.protocol = url.protocol === 'ws:' ? 'http:' : 'https:';
  return url.origin;
}

export async function testDeepgramKey(apiKey: string, listenUrl?: string): Promise<{ ok: boolean; message: string }> {
  try {
    const response = await fetch(`${deepgramHttpBase(listenUrl)}/v1/projects`, {
      headers: { Authorization: `Token ${apiKey}` },
      signal: AbortSignal.timeout(10_000)
    });
    if (response.ok) return { ok: true, message: 'Deepgram accepted the key.' };
    if (response.status === 401 || response.status === 403) return { ok: false, message: 'Deepgram rejected this key.' };
    return { ok: false, message: `Deepgram returned HTTP ${response.status}.` };
  } catch (error) {
    const name = (error as Error).name;
    if (name === 'TimeoutError') return { ok: false, message: 'Deepgram did not answer within 10 seconds.' };
    return { ok: false, message: `Couldn't reach Deepgram: ${(error as Error).message}` };
  }
}
