import { parseAnswer } from '../shared/answer';
import { buildMessages, buildSystemPrompt } from '../shared/prompt';
import { isFiller, UtteranceAssembler } from '../shared/utterance';
import type {
  Mode,
  Preferences,
  Profile,
  SessionSnapshot,
  SessionStatus,
  ToastLevel,
  TranscriberState,
  Turn
} from '../shared/types';
import { AnswerError } from './answer-engine';
import type { AnswerEngine } from './answer-engine';
import type { Logger } from './log';
import { TranscriberError } from './transcriber';
import type { Transcriber, TranscriberEvent, TranscriberFactory } from './transcriber';

export const SAMPLE_RATE = 16_000;
export const MERGE_WINDOW_MS = 6_000;
export const FINALIZE_TIMEOUT_MS = 1_500;
export const MAX_TURNS = 30;
export const MAX_QUESTION_CHARS = 2_000;
const EMIT_DELAY_MS = 33;

export interface AudioSource {
  start(source: string): Promise<{ label: string }>;
  stop(): void;
}

export interface SessionDeps {
  profile(): Profile;
  prefs(): Preferences;
  setMode(mode: Mode): void;
  deepgramKey(): string | null;
  deepgramUrl?: string | undefined;
  createTranscriber: TranscriberFactory;
  engine: AnswerEngine;
  audio: AudioSource;
  onState(snapshot: SessionSnapshot): void;
  onToast(level: ToastLevel, message: string): void;
  onListeningChange?(listening: boolean): void;
  logger: Logger;
  now?(): number;
}

interface ActiveAnswer {
  turn: Turn;
  controller: AbortController;
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof TranscriberError || error instanceof AnswerError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export class Session {
  private status: SessionStatus = 'idle';
  private transcriberState: TranscriberState = 'idle';
  private transcriber: Transcriber | null = null;
  private readonly assembler = new UtteranceAssembler();
  private turns: Turn[] = [];
  private readonly rawAnswers = new Map<number, string>();
  private nextTurnId = 1;
  private active: ActiveAnswer | null = null;
  private awaitingFinalize = false;
  private finalizeTimer: NodeJS.Timeout | null = null;
  private emitTimer: NodeJS.Timeout | null = null;
  private audioLabel = '';
  private generation = 0;
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly deps: SessionDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  get listening(): boolean {
    return this.status === 'listening';
  }

  snapshot(): SessionSnapshot {
    const prefs = this.deps.prefs();
    return {
      status: this.status,
      transcriber: this.transcriberState,
      mode: prefs.mode,
      model: prefs.model,
      interim: this.assembler.display,
      turns: this.turns.map((turn) => ({ ...turn })),
      audioLabel: this.audioLabel
    };
  }

  start(): Promise<void> {
    return this.enqueue(() => this.doStart());
  }

  stop(): Promise<void> {
    return this.enqueue(() => this.doStop());
  }

  toggle(): Promise<void> {
    return this.enqueue(() => (this.status === 'idle' ? this.doStart() : this.doStop()));
  }

  pushAudio(pcm: Buffer): void {
    if (this.status === 'listening' || this.status === 'starting') this.transcriber?.send(pcm);
  }

  audioEnded(message: string): void {
    void this.enqueue(async () => {
      if (this.status !== 'listening' && this.status !== 'starting') return;
      this.deps.onToast('error', message);
      await this.doStop();
    });
  }

  setMode(mode: Mode): void {
    if (this.deps.prefs().mode === mode) return;
    this.deps.setMode(mode);
    this.emitNow();
  }

  refresh(): void {
    this.emitNow();
  }

  clear(): void {
    if (this.active) {
      this.active.controller.abort();
      this.active = null;
    }
    this.turns = [];
    this.rawAnswers.clear();
    this.emitNow();
  }

  answerNow(): void {
    if (this.status === 'listening' && this.assembler.hasInterim) {
      if (this.awaitingFinalize) return;
      this.awaitingFinalize = true;
      this.transcriber?.finalize();
      this.finalizeTimer = setTimeout(() => {
        this.finalizeTimer = null;
        if (!this.awaitingFinalize) return;
        this.awaitingFinalize = false;
        const text = this.assembler.flush();
        if (text) this.ask(text, true);
        this.emitSoon();
      }, FINALIZE_TIMEOUT_MS);
      return;
    }
    if (this.status === 'listening' && this.assembler.hasFinals) {
      const text = this.assembler.flush();
      if (text) this.ask(text, true);
      this.emitSoon();
      return;
    }
    const last = this.turns.at(-1);
    if (!last) {
      this.deps.onToast('info', 'Nothing to answer yet.');
      return;
    }
    if (this.active) this.active.controller.abort();
    this.restart(last);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = null;
    if (this.active) this.active.controller.abort();
    this.active = null;
    await this.teardown();
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async doStart(): Promise<void> {
    if (this.status !== 'idle' || this.disposed) return;
    const apiKey = this.deps.deepgramKey();
    if (!apiKey) {
      this.deps.onToast('error', 'Add your Deepgram API key in Settings before you start listening.');
      return;
    }
    const prefs = this.deps.prefs();
    const generation = ++this.generation;
    this.status = 'starting';
    this.assembler.reset();
    this.audioLabel = '';
    this.emitNow();
    try {
      const transcriber = this.deps.createTranscriber(
        {
          apiKey,
          url: this.deps.deepgramUrl,
          language: prefs.language,
          keyterms: prefs.keyterms,
          sampleRate: SAMPLE_RATE
        },
        {
          onEvent: (event) => {
            if (generation === this.generation) this.handleTranscript(event);
          },
          onState: (state) => {
            if (generation !== this.generation) return;
            this.transcriberState = state;
            this.emitSoon();
          },
          onError: (error) => {
            if (generation === this.generation) this.handleTranscriberFailure(error);
          }
        }
      );
      this.transcriber = transcriber;
      await transcriber.start();
      const { label } = await this.deps.audio.start(prefs.audioSource);
      this.audioLabel = label;
      this.status = 'listening';
      this.deps.logger.info('listening started', { language: prefs.language, model: prefs.model });
      this.deps.onListeningChange?.(true);
      this.emitNow();
    } catch (error) {
      this.deps.logger.warn('listening failed to start', error);
      this.deps.onToast('error', describeError(error, 'Could not start listening.'));
      await this.teardown();
      this.status = 'idle';
      this.emitNow();
    }
  }

  private async doStop(): Promise<void> {
    if (this.status !== 'listening' && this.status !== 'starting') return;
    this.status = 'stopping';
    this.emitNow();
    await this.teardown();
    this.status = 'idle';
    this.deps.logger.info('listening stopped');
    this.deps.onListeningChange?.(false);
    this.emitNow();
  }

  private async teardown(): Promise<void> {
    this.clearFinalize();
    this.generation += 1;
    try {
      this.deps.audio.stop();
    } catch (error) {
      this.deps.logger.warn('audio stop failed', error);
    }
    const transcriber = this.transcriber;
    this.transcriber = null;
    if (transcriber) {
      try {
        await transcriber.stop();
      } catch (error) {
        this.deps.logger.warn('transcriber stop failed', error);
      }
    }
    this.assembler.reset();
    this.transcriberState = 'idle';
  }

  private handleTranscriberFailure(error: TranscriberError): void {
    void this.enqueue(async () => {
      if (this.status !== 'listening' && this.status !== 'starting') return;
      this.deps.onToast('error', error.message);
      await this.doStop();
    });
  }

  private handleTranscript(event: TranscriberEvent): void {
    if (this.status !== 'listening' && this.status !== 'starting') return;
    let utterance: string | null;
    if (event.type === 'result') {
      utterance = this.assembler.push(event);
    } else if (event.type === 'utterance-end') {
      utterance = this.assembler.utteranceEnd();
    } else {
      return;
    }
    if (utterance !== null) {
      const forced = this.awaitingFinalize;
      this.clearFinalize();
      this.ask(utterance, forced);
    }
    this.emitSoon();
  }

  private clearFinalize(): void {
    this.awaitingFinalize = false;
    if (this.finalizeTimer) {
      clearTimeout(this.finalizeTimer);
      this.finalizeTimer = null;
    }
  }

  private ask(question: string, forced: boolean): void {
    if (!forced && isFiller(question)) {
      this.deps.logger.info('skipped filler utterance');
      return;
    }
    const now = this.now();
    const last = this.turns.at(-1);
    if (last && now - last.startedAt < MERGE_WINDOW_MS) {
      if (this.active?.turn === last) this.active.controller.abort();
      last.question = `${last.question} ${question}`.trim().slice(-MAX_QUESTION_CHARS);
      this.restart(last);
      return;
    }
    if (this.active) {
      this.active.controller.abort();
      if (this.active.turn.status === 'streaming') this.active.turn.status = 'cancelled';
      this.active = null;
    }
    const turn: Turn = {
      id: this.nextTurnId++,
      question: question.slice(-MAX_QUESTION_CHARS),
      answer: '',
      kind: 'answer',
      status: 'streaming',
      mode: this.deps.prefs().mode,
      startedAt: now
    };
    this.turns.push(turn);
    if (this.turns.length > MAX_TURNS) {
      for (const removed of this.turns.splice(0, this.turns.length - MAX_TURNS)) this.rawAnswers.delete(removed.id);
    }
    void this.run(turn);
  }

  private restart(turn: Turn): void {
    turn.answer = '';
    turn.kind = 'answer';
    turn.status = 'streaming';
    turn.startedAt = this.now();
    delete turn.error;
    delete turn.firstTokenMs;
    this.rawAnswers.delete(turn.id);
    void this.run(turn);
  }

  private async run(turn: Turn): Promise<void> {
    const controller = new AbortController();
    this.active = { turn, controller };
    const prefs = this.deps.prefs();
    turn.mode = prefs.mode;
    const history = this.turns
      .filter((other) => other.id < turn.id && other.status === 'done')
      .map((other) => ({ question: other.question, answer: this.rawAnswers.get(other.id) ?? other.answer }));
    let raw = '';
    this.emitSoon();
    try {
      const result = await this.deps.engine.stream(
        {
          model: prefs.model,
          system: buildSystemPrompt(this.deps.profile(), prefs.mode),
          messages: buildMessages(history, turn.question)
        },
        (delta) => {
          if (controller.signal.aborted) return;
          if (turn.firstTokenMs === undefined) turn.firstTokenMs = this.now() - turn.startedAt;
          raw += delta;
          const parsed = parseAnswer(raw, turn.mode);
          turn.kind = parsed.kind;
          turn.answer = parsed.body;
          this.emitSoon();
        },
        controller.signal
      );
      if (controller.signal.aborted) return;
      const text = (result.text || raw).trim();
      const parsed = parseAnswer(text, turn.mode, true);
      turn.kind = parsed.kind;
      turn.answer = parsed.body.trim();
      this.rawAnswers.set(turn.id, text);
      if (result.refused) {
        turn.status = 'error';
        turn.error = 'The model declined to answer this one.';
        this.deps.onToast('warning', turn.error);
      } else if (!turn.answer) {
        turn.status = 'error';
        turn.error = 'The model returned an empty answer.';
      } else {
        turn.status = 'done';
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const failure = error instanceof AnswerError ? error : new AnswerError(describeError(error, 'Answer failed.'), 'unknown');
      if (failure.code === 'aborted') return;
      turn.status = 'error';
      turn.error = failure.message;
      this.deps.logger.warn('answer failed', { code: failure.code, message: failure.message });
      this.deps.onToast('error', failure.message);
    } finally {
      if (this.active?.controller === controller) this.active = null;
      this.emitSoon();
    }
  }

  private emitSoon(): void {
    if (this.emitTimer || this.disposed) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emitNow();
    }, EMIT_DELAY_MS);
  }

  private emitNow(): void {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    if (this.disposed) return;
    try {
      this.deps.onState(this.snapshot());
    } catch (error) {
      this.deps.logger.error('state broadcast failed', error);
    }
  }
}
