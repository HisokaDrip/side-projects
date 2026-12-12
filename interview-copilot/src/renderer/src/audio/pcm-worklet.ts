import { Downsampler, floatToInt16, levelFromRms, mixToMono } from '../../../shared/pcm';

interface CaptureOptions {
  targetRate?: number;
  chunkMs?: number;
}

declare const sampleRate: number;

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}

declare function registerProcessor(
  name: string,
  processor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor & {
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  }
): void;

class Pcm16CaptureProcessor extends AudioWorkletProcessor {
  private readonly downsampler: Downsampler;
  private readonly chunk: Int16Array;
  private mono = new Float32Array(128);
  private resampled = new Float32Array(64);
  private filled = 0;
  private sumSquares = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    const settings = (options?.processorOptions ?? {}) as CaptureOptions;
    const targetRate = settings.targetRate ?? 16_000;
    const chunkMs = settings.chunkMs ?? 100;
    this.downsampler = new Downsampler(sampleRate, targetRate);
    this.chunk = new Int16Array(Math.max(160, Math.round((targetRate * chunkMs) / 1000)));
  }

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0];
    const first = channels?.[0];
    if (!channels || !first) return true;
    if (this.mono.length < first.length) this.mono = new Float32Array(first.length);
    const frames = mixToMono(channels, this.mono);
    const needed = this.downsampler.maxOutput(frames);
    if (this.resampled.length < needed) this.resampled = new Float32Array(needed);
    const produced = this.downsampler.process(this.mono.subarray(0, frames), this.resampled);
    for (let i = 0; i < produced; i++) {
      const sample = this.resampled[i]!;
      this.sumSquares += sample * sample;
      this.chunk[this.filled++] = floatToInt16(sample);
      if (this.filled === this.chunk.length) this.flush();
    }
    return true;
  }

  private flush(): void {
    const pcm = this.chunk.slice(0, this.filled);
    const level = levelFromRms(Math.sqrt(this.sumSquares / this.filled));
    this.port.postMessage({ pcm: pcm.buffer, level }, [pcm.buffer]);
    this.filled = 0;
    this.sumSquares = 0;
  }
}

registerProcessor('pcm16-capture', Pcm16CaptureProcessor);
