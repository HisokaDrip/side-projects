import type { AudioCommand } from '../shared/types';
import type { AudioSource } from './session';

interface PendingStart {
  resolve: (value: { label: string }) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class AudioBridge implements AudioSource {
  private nextId = 1;
  private readonly pending = new Map<number, PendingStart>();

  constructor(
    private readonly send: (command: AudioCommand) => boolean,
    private readonly prepare: (source: string) => Promise<void> = async () => undefined,
    private readonly timeoutMs = 20_000
  ) {}

  async start(source: string): Promise<{ label: string }> {
    await this.prepare(source);
    const requestId = this.nextId++;
    return new Promise<{ label: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Audio capture did not start within ${Math.round(this.timeoutMs / 1000)} seconds.`));
      }, this.timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      if (!this.send({ type: 'start', source, requestId })) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new Error('The main window is not available to capture audio.'));
      }
    });
  }

  started(requestId: number, label: string): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(requestId);
    pending.resolve({ label });
  }

  failed(requestId: number, message: string): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(requestId);
    pending.reject(new Error(message));
  }

  stop(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Audio capture was cancelled.'));
    }
    this.pending.clear();
    this.send({ type: 'stop' });
  }
}
