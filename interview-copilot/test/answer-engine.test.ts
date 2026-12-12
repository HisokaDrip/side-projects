import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AnswerError, ClaudeAnswerEngine, MAX_ANSWER_TOKENS, toAnswerError } from '../src/main/answer-engine';
import type { AnswerRequest } from '../src/main/answer-engine';
import { MockAnthropic } from './helpers/mock-anthropic';

const KEY = 'sk-ant-test-0123456789abcdef';
const ENV_NAMES = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CONFIG_DIR', 'ANTHROPIC_PROFILE'] as const;

const request = (model: AnswerRequest['model'] = 'claude-haiku-5-5'): AnswerRequest => ({
  model,
  system: 'You help the user answer interview questions.',
  messages: [{ role: 'user', content: '<transcript>\nWhy this company?\n</transcript>' }]
});

describe('ClaudeAnswerEngine', () => {
  let mock: MockAnthropic;
  let key: string | null;
  let engine: ClaudeAnswerEngine;
  const saved = new Map<string, string | undefined>();

  beforeAll(async () => {
    mock = await MockAnthropic.start(KEY);
    for (const name of ENV_NAMES) saved.set(name, process.env[name]);
    for (const name of ENV_NAMES) delete process.env[name];
    process.env.ANTHROPIC_BASE_URL = mock.url;
    process.env.ANTHROPIC_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'copilot-anthropic-'));
    key = KEY;
    engine = new ClaudeAnswerEngine(() => key, { maxRetries: 0, timeoutMs: 5_000 });
  });

  afterEach(() => {
    key = KEY;
  });

  afterAll(async () => {
    await mock.close();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const run = (model: AnswerRequest['model'] = 'claude-haiku-5-5', signal = new AbortController().signal) => {
    const deltas: string[] = [];
    return { deltas, result: engine.stream(request(model), (delta) => deltas.push(delta), signal) };
  };

  it('streams a short Haiku answer with caching and no thinking', async () => {
    mock.enqueue({ text: 'Because your platform team works on the problems I like most.', chunkSize: 9 });
    const { deltas, result } = run();
    expect(await result).toEqual({
      text: 'Because your platform team works on the problems I like most.',
      stopReason: 'end_turn',
      refused: false
    });
    expect(deltas.length).toBeGreaterThan(3);
    const sent = mock.messageRequests.at(-1)!;
    expect(sent.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent.headers['anthropic-beta']).toBeUndefined();
    expect(sent.body).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: MAX_ANSWER_TOKENS,
      stream: true,
      system: [{ type: 'text', text: 'You help the user answer interview questions.', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: '<transcript>\nWhy this company?\n</transcript>' }],
      cache_control: { type: 'ephemeral' },
      output_config: { effort: 'low' },
      thinking: { type: 'disabled' }
    });
  });

  it('turns on the server-side fallback for Sonnet', async () => {
    const { result } = run('claude-sonnet-5-5');
    await result;
    const sent = mock.messageRequests.at(-1)!;
    expect(sent.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
    expect(sent.body).toMatchObject({ model: 'claude-sonnet-5-5', thinking: { type: 'between_tools' }, fallbacks: 'default' });
    expect(sent.body).not.toHaveProperty('betas');
  });

  it('flags refusals', async () => {
    mock.enqueue({ text: '', stopReason: 'refusal' });
    expect(await run().result).toEqual({ text: '', stopReason: 'refusal', refused: true });
  });

  it.each([
    [429, 'rate_limit_error', 'rate-limit'],
    [529, 'overloaded_error', 'overloaded'],
    [500, 'api_error', 'server'],
    [400, 'invalid_request_error', 'bad-request'],
    [404, 'not_found_error', 'not-found'],
    [403, 'permission_error', 'permission'],
    [402, 'billing_error', 'billing']
  ])('maps HTTP %i to %s', async (status, errorType, code) => {
    mock.enqueue({ status, errorType });
    await expect(run().result).rejects.toMatchObject({ name: 'AnswerError', code });
  });

  it('reports a rejected key', async () => {
    key = 'sk-ant-wrong-0000000000';
    await expect(run().result).rejects.toMatchObject({ code: 'auth', message: 'Anthropic rejected the credentials. Check the API key in Settings.' });
  });

  it('reports missing credentials', async () => {
    key = null;
    await expect(run().result).rejects.toMatchObject({ code: 'credentials' });
  });

  it('stops streaming when aborted', async () => {
    mock.enqueue({ text: 'This answer keeps going for a while so it can be cut off.', chunkSize: 4, delayMs: 30, holdOpen: true });
    const controller = new AbortController();
    const { deltas, result } = run('claude-haiku-5-5', controller.signal);
    const settled = result.then(
      () => null,
      (error: unknown) => error
    );
    while (deltas.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    expect(await settled).toMatchObject({ code: 'aborted' });
  });

  it('checks credentials against the models endpoint', async () => {
    expect(await engine.testCredentials('claude-sonnet-5-5')).toEqual({
      ok: true,
      message: 'Anthropic accepted the credentials and claude-sonnet-5-5 is available.'
    });
    expect(mock.requests.at(-1)?.path).toBe('/v1/models/claude-sonnet-5-5');
    key = 'sk-ant-wrong-0000000000';
    expect(await engine.testCredentials('claude-haiku-5-5')).toEqual({
      ok: false,
      message: 'Anthropic rejected the credentials. Check the API key in Settings.'
    });
  });
});

describe('toAnswerError', () => {
  it('maps transport failures', () => {
    expect(toAnswerError(new Anthropic.APIUserAbortError(), 'm').code).toBe('aborted');
    expect(toAnswerError(new Anthropic.APIConnectionTimeoutError(), 'm').code).toBe('timeout');
    expect(toAnswerError(new Anthropic.APIConnectionError({ message: 'socket hang up' }), 'm').code).toBe('network');
    expect(toAnswerError(Object.assign(new Error('x'), { name: 'AbortError' }), 'm').code).toBe('aborted');
    expect(toAnswerError('weird', 'm')).toMatchObject({ code: 'unknown', message: 'weird' });
    const existing = new AnswerError('kept', 'billing');
    expect(toAnswerError(existing, 'm')).toBe(existing);
  });
});
