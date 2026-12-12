import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockReply {
  text?: string;
  stopReason?: string;
  status?: number;
  errorType?: string;
  chunkSize?: number;
  delayMs?: number;
  holdOpen?: boolean;
}

export interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown> | null;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function sse(response: ServerResponse, event: string, data: unknown): void {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export class MockAnthropic {
  readonly requests: RecordedRequest[] = [];
  private readonly replies: MockReply[] = [];
  defaultReply: MockReply = { text: 'I would start with the problem I was solving.' };

  private constructor(
    private readonly server: Server,
    readonly apiKey: string
  ) {}

  static async start(apiKey: string): Promise<MockAnthropic> {
    let mock: MockAnthropic | null = null;
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        void mock!.handle(request.method ?? 'GET', request.url ?? '/', request.headers, Buffer.concat(chunks), response);
      });
    });
    mock = new MockAnthropic(server, apiKey);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return mock;
  }

  get url(): string {
    const { port } = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  get messageRequests(): RecordedRequest[] {
    return this.requests.filter((request) => request.path.startsWith('/v1/messages'));
  }

  enqueue(...replies: MockReply[]): void {
    this.replies.push(...replies);
  }

  async waitForMessages(count: number, timeoutMs = 10_000): Promise<RecordedRequest> {
    const deadline = Date.now() + timeoutMs;
    while (this.messageRequests.length < count) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for message request ${count}`);
      await sleep(25);
    }
    return this.messageRequests[count - 1]!;
  }

  private error(response: ServerResponse, status: number, type: string, message: string): void {
    response.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_mock', 'retry-after': '0' });
    response.end(JSON.stringify({ type: 'error', error: { type, message } }));
  }

  private async handle(
    method: string,
    path: string,
    headers: IncomingHttpHeaders,
    rawBody: Buffer,
    response: ServerResponse
  ): Promise<void> {
    let body: Record<string, unknown> | null = null;
    try {
      body = rawBody.length ? (JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>) : null;
    } catch {
      body = null;
    }
    this.requests.push({ method, path, headers, body });

    const bearer = headers.authorization?.replace(/^Bearer\s+/i, '');
    if ((headers['x-api-key'] ?? bearer) !== this.apiKey) {
      this.error(response, 401, 'authentication_error', 'invalid credentials');
      return;
    }

    if (method === 'GET' && path.startsWith('/v1/models/')) {
      const id = decodeURIComponent(path.slice('/v1/models/'.length).split('?')[0] ?? '');
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ type: 'model', id, display_name: id, created_at: '2026-01-01T00:00:00Z' }));
      return;
    }

    if (method !== 'POST' || !path.startsWith('/v1/messages')) {
      this.error(response, 404, 'not_found_error', 'not found');
      return;
    }

    const reply = this.replies.shift() ?? this.defaultReply;
    if (reply.status && reply.status >= 400) {
      this.error(response, reply.status, reply.errorType ?? 'api_error', `mock ${reply.status}`);
      return;
    }

    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': 'req_mock' });
    const model = typeof body?.model === 'string' ? body.model : 'claude-haiku-5-5';
    sse(response, 'message_start', {
      type: 'message_start',
      message: {
        id: 'msg_mock',
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 42, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
      }
    });
    sse(response, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    const text = reply.text ?? '';
    const size = reply.chunkSize ?? 6;
    for (let offset = 0; offset < text.length; offset += size) {
      if (response.destroyed) return;
      sse(response, 'content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: text.slice(offset, offset + size) }
      });
      if (reply.delayMs) await sleep(reply.delayMs);
    }
    if (reply.holdOpen) {
      await new Promise<void>((resolve) => response.on('close', () => resolve()));
      return;
    }
    sse(response, 'content_block_stop', { type: 'content_block_stop', index: 0 });
    sse(response, 'message_delta', {
      type: 'message_delta',
      delta: { stop_reason: reply.stopReason ?? 'end_turn', stop_sequence: null },
      usage: { output_tokens: Math.max(1, Math.ceil(text.length / 4)) }
    });
    sse(response, 'message_stop', { type: 'message_stop' });
    response.end();
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
