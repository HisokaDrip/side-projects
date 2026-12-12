export class Downsampler {
  readonly ratio: number;
  private remaining: number;
  private sum = 0;

  constructor(inputRate: number, outputRate: number) {
    if (!(inputRate > 0) || !(outputRate > 0)) throw new RangeError('Sample rates must be positive');
    this.ratio = inputRate / outputRate;
    this.remaining = this.ratio;
  }

  maxOutput(inputLength: number): number {
    return Math.ceil(inputLength / this.ratio) + 1;
  }

  process(input: Float32Array, output: Float32Array): number {
    let written = 0;
    for (let i = 0; i < input.length; i++) {
      const sample = input[i]!;
      let weight = 1;
      while (weight > 0) {
        const take = Math.min(weight, this.remaining);
        this.sum += sample * take;
        this.remaining -= take;
        weight -= take;
        if (this.remaining <= 1e-9) {
          output[written++] = this.sum / this.ratio;
          this.sum = 0;
          this.remaining += this.ratio;
        }
      }
    }
    return written;
  }
}

export function floatToInt16(sample: number): number {
  const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

export function levelFromRms(rms: number): number {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db + 60) / 60));
}

export function mixToMono(channels: readonly Float32Array[], target: Float32Array): number {
  const first = channels[0];
  if (!first) return 0;
  const frames = Math.min(first.length, target.length);
  if (channels.length === 1) {
    target.set(first.subarray(0, frames));
    return frames;
  }
  for (let i = 0; i < frames; i++) {
    let total = 0;
    for (const channel of channels) total += channel[i] ?? 0;
    target[i] = total / channels.length;
  }
  return frames;
}
