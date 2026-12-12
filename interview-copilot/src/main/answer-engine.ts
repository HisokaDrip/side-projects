import Anthropic from '@anthropic-ai/sdk';
import type { BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ChatMessage } from '../shared/prompt';
import type { KeyTestResult, ModelChoice } from '../shared/types';

export const MAX_ANSWER_TOKENS = 300;

export interface AnswerRequest {
  model: ModelChoice;
  system: string;
  messages: ChatMessage[];
}

export interface AnswerResult {
  text: string;
  stopReason: string | null;
  refused: boolean;
}

export type AnswerErrorCode =
  | 'aborted'
  | 'auth'
  | 'permission'
  | 'not-found'
  | 'rate-limit'
  | 'billing'
  | 'bad-request'
  | 'overloaded'
  | 'server'
  | 'timeout'
  | 'network'
  | 'credentials'
  | 'unknown';

export class AnswerError extends Error {
  constructor(
    message: string,
    readonly code: AnswerErrorCode
  ) {
    super(message);
    this.name = 'AnswerError';
  }
}

export interface AnswerEngine {
  stream(request: AnswerRequest, onText: (delta: string) => void, signal: AbortSignal): Promise<AnswerResult>;
}

export function buildRequestParams(request: AnswerRequest): BetaMessageStreamParams {
  const base: BetaMessageStreamParams = {
    model: request.model,
    max_tokens: MAX_ANSWER_TOKENS,
    system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
    messages: request.messages.map((message) => ({ role: message.role, content: message.content })),
    cache_control: { type: 'ephemeral' },
    output_config: { effort: 'low' }
  };
  if (request.model === 'claude-sonnet-5-5') {
    return {
      ...base,
      thinking: { type: 'between_tools' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default'
    };
  }
  return { ...base, thinking: { type: 'disabled' } };
}

function detail(error: InstanceType<typeof Anthropic.APIError>): string {
  return error.apiMessage ?? error.message;
}

export function toAnswerError(error: unknown, model: string): AnswerError {
  if (error instanceof AnswerError) return error;
  if (error instanceof Anthropic.APIUserAbortError) return new AnswerError('Cancelled.', 'aborted');
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new AnswerError('The request to Anthropic timed out.', 'timeout');
  if (error instanceof Anthropic.APIConnectionError) {
    return new AnswerError("Can't reach Anthropic. Check your internet connection.", 'network');
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return new AnswerError('Anthropic rejected the credentials. Check the API key in Settings.', 'auth');
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new AnswerError(`This Anthropic key isn't allowed to use ${model}.`, 'permission');
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new AnswerError(`${model} isn't available to this Anthropic account.`, 'not-found');
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new AnswerError('Anthropic rate limit reached. Wait a moment and try again.', 'rate-limit');
  }
  if (error instanceof Anthropic.PaymentRequiredError) {
    return new AnswerError('Anthropic billing problem. Check the credit balance on your account.', 'billing');
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new AnswerError(`Anthropic rejected the request: ${detail(error)}`, 'bad-request');
  }
  if (error instanceof Anthropic.APIError) {
    if (error.status === 529 || error.type === 'overloaded_error') {
      return new AnswerError('Anthropic is overloaded right now. Try again in a moment.', 'overloaded');
    }
    if (error.type === 'rate_limit_error') {
      return new AnswerError('Anthropic rate limit reached. Wait a moment and try again.', 'rate-limit');
    }
    if (error.type === 'billing_error') {
      return new AnswerError('Anthropic billing problem. Check the credit balance on your account.', 'billing');
    }
    return new AnswerError(`Anthropic error: ${detail(error)}`, 'server');
  }
  if (error instanceof Anthropic.CredentialsError) {
    return new AnswerError('No Anthropic credentials found. Add an API key in Settings.', 'credentials');
  }
  if (error instanceof Error && error.name === 'AbortError') return new AnswerError('Cancelled.', 'aborted');
  return new AnswerError(error instanceof Error ? error.message : String(error), 'unknown');
}

export interface ClaudeEngineOptions {
  timeoutMs?: number;
  maxRetries?: number;
}

export class ClaudeAnswerEngine implements AnswerEngine {
  private cached: { key: string | null; client: Anthropic } | null = null;

  constructor(
    private readonly getApiKey: () => string | null,
    private readonly options: ClaudeEngineOptions = {}
  ) {}

  private client(): Anthropic {
    const key = this.getApiKey();
    if (this.cached && this.cached.key === key) return this.cached.client;
    const client = new Anthropic({
      ...(key ? { apiKey: key } : {}),
      maxRetries: this.options.maxRetries ?? 1,
      timeout: this.options.timeoutMs ?? 20_000
    });
    this.cached = { key, client };
    return client;
  }

  async stream(request: AnswerRequest, onText: (delta: string) => void, signal: AbortSignal): Promise<AnswerResult> {
    let text = '';
    try {
      const stream = this.client().beta.messages.stream(buildRequestParams(request), { signal });
      stream.on('text', (delta) => {
        text += delta;
        onText(delta);
      });
      const message = await stream.finalMessage();
      return { text, stopReason: message.stop_reason, refused: message.stop_reason === 'refusal' };
    } catch (error) {
      throw toAnswerError(error, request.model);
    }
  }

  async testCredentials(model: ModelChoice): Promise<KeyTestResult> {
    try {
      await this.client().models.retrieve(model, {}, { timeout: 10_000, maxRetries: 0 });
      return { ok: true, message: `Anthropic accepted the credentials and ${model} is available.` };
    } catch (error) {
      return { ok: false, message: toAnswerError(error, model).message };
    }
  }
}
