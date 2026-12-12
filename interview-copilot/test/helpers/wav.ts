import { writeFileSync } from 'node:fs';

export interface SineOptions {
  sampleRate?: number;
  seconds?: number;
  frequency?: number;
  amplitude?: number;
}

export function sineSamples({ sampleRate = 48_000, seconds = 1, frequency = 440, amplitude = 0.5 }: SineOptions = {}): Float32Array {
  const samples = new Float32Array(Math.round(sampleRate * seconds));
  for (let i = 0; i < samples.length; i++) samples[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * amplitude;
  return samples;
}

export function writeSineWav(path: string, options: SineOptions = {}): void {
  const sampleRate = options.sampleRate ?? 48_000;
  const samples = sineSamples(options);
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => data.writeInt16LE(Math.round(sample * 32767), index * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(path, Buffer.concat([header, data]));
}
