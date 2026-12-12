import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

export interface ResultOptions {
  isFinal?: boolean;
  speechFinal?: boolean;
  fromFinalize?: boolean;
}

export class MockDeepgramConnection {
  readonly audio: Buffer[] = [];
  readonly controls: string[] = [];
  private waiters: Array<() => void> = [];

  constructor(
    readonly socket: WebSocket,
    readonly params: URLSearchParams,
    readonly authorization: string | undefined
  ) {
    socket.on('message', (data, isBinary) => {
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (isBinary) {
        this.audio.push(buffer);
      } else {
        const type = (JSON.parse(buffer.toString('utf8')) as { type: string }).type;
        this.controls.push(type);
        if (type === 'CloseStream') socket.close(1000);
      }
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  get audioBytes(): number {
    return this.audio.reduce((total, chunk) => total + chunk.length, 0);
  }

  pcm(): Int16Array {
    const joined = Buffer.concat(this.audio);
    return new Int16Array(joined.buffer.slice(joined.byteOffset, joined.byteOffset + joined.byteLength));
  }

  async waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for the mock Deepgram condition');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  sendResult(transcript: string, options: ResultOptions = {}): void {
    this.socket.send(
      JSON.stringify({
        type: 'Results',
        channel_index: [0, 1],
        duration: 1,
        start: 0,
        is_final: options.isFinal ?? false,
        speech_final: options.speechFinal ?? false,
        from_finalize: options.fromFinalize ?? false,
        channel: { alternatives: [{ transcript, confidence: 0.98, words: [] }] },
        metadata: { request_id: 'mock', model_info: { name: 'nova-3', version: 'mock', arch: 'mock' } }
      })
    );
  }

  sendUtteranceEnd(): void {
    this.socket.send(JSON.stringify({ type: 'UtteranceEnd', channel: [0, 1], last_word_end: 1.2 }));
  }
}

export interface MockDeepgramOptions {
  apiKey: string;
  rejectStatus?: number;
}

export class MockDeepgram {
  readonly connections: MockDeepgramConnection[] = [];
  rejectStatus: number | undefined;
  private connectionWaiters: Array<() => void> = [];

  private constructor(
    private readonly server: Server,
    private readonly wss: WebSocketServer,
    private readonly apiKey: string
  ) {}

  static async start(options: MockDeepgramOptions): Promise<MockDeepgram> {
    const wss = new WebSocketServer({ noServer: true });
    const server = createServer((request, response) => {
      if (request.url?.startsWith('/v1/projects')) {
        const ok = request.headers.authorization === `Token ${options.apiKey}`;
        response.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
        response.end(ok ? '{"projects":[]}' : '{"err_code":"INVALID_AUTH","err_msg":"Invalid credentials."}');
        return;
      }
      response.writeHead(404);
      response.end();
    });
    const mock = new MockDeepgram(server, wss, options.apiKey);
    mock.rejectStatus = options.rejectStatus;
    server.on('upgrade', (request, socket, head) => mock.upgrade(request, socket, head));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return mock;
  }

  get url(): string {
    const { port } = this.server.address() as AddressInfo;
    return `ws://127.0.0.1:${port}/v1/listen`;
  }

  get latest(): MockDeepgramConnection {
    const connection = this.connections.at(-1);
    if (!connection) throw new Error('No Deepgram connection yet');
    return connection;
  }

  async waitForConnection(count = 1, timeoutMs = 10_000): Promise<MockDeepgramConnection> {
    const deadline = Date.now() + timeoutMs;
    while (this.connections.length < count) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for Deepgram connection ${count}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50);
        this.connectionWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return this.connections[count - 1]!;
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const authorized = request.headers.authorization === `Token ${this.apiKey}`;
    const status = !authorized ? 401 : this.rejectStatus;
    if (status) {
      const body = JSON.stringify({ err_code: 'REJECTED', err_msg: status === 401 ? 'Invalid credentials.' : 'Rejected by mock.' });
      socket.end(
        `HTTP/1.1 ${status} Rejected\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`
      );
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      this.connections.push(new MockDeepgramConnection(ws, url.searchParams, request.headers.authorization));
      for (const wake of this.connectionWaiters.splice(0)) wake();
    });
  }

  async close(): Promise<void> {
    for (const client of this.wss.clients) client.terminate();
    this.wss.close();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

export function dominantFrequency(samples: Int16Array, sampleRate: number): number {
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) {
    if ((samples[i - 1]! < 0 && samples[i]! >= 0) || (samples[i - 1]! >= 0 && samples[i]! < 0)) crossings++;
  }
  return crossings / 2 / (samples.length / sampleRate);
}
