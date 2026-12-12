import workletUrl from './pcm-worklet.ts?worker&url';

export const TARGET_RATE = 16_000;
export const CHUNK_MS = 100;

export interface CaptureCallbacks {
  onChunk(pcm: ArrayBuffer, level: number): void;
  onEnded(message: string): void;
}

interface CaptureMessage {
  pcm: ArrayBuffer;
  level: number;
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

async function openSystemAudio(): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
  for (const track of stream.getVideoTracks()) {
    track.stop();
    stream.removeTrack(track);
  }
  if (stream.getAudioTracks().length === 0) {
    stopStream(stream);
    throw new Error('System audio capture returned no audio. Check that Windows has an active playback device.');
  }
  return stream;
}

function openInputDevice(deviceId: string): Promise<MediaStream> {
  const constraints: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 1 }
  };
  if (deviceId && deviceId !== 'default') constraints.deviceId = { exact: deviceId };
  return navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
}

export function describeCaptureError(error: unknown, source: string): string {
  const name = error instanceof Error ? error.name : '';
  switch (name) {
    case 'NotAllowedError':
      return source === 'system'
        ? 'System audio capture was blocked.'
        : 'Access to the audio input was denied. Allow microphone access for Interview Copilot in your system privacy settings.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'The selected audio input was not found. Pick another source in Settings.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The audio input is busy or unavailable. Close other apps using it, or pick another source.';
    case 'NotSupportedError':
      return 'This audio source is not supported on this computer.';
    default:
      return error instanceof Error && error.message ? error.message : 'Audio capture failed.';
  }
}

export class AudioCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private generation = 0;

  constructor(private readonly callbacks: CaptureCallbacks) {}

  async start(source: string): Promise<string> {
    await this.stop();
    const generation = ++this.generation;
    const stream = source === 'system' ? await openSystemAudio() : await openInputDevice(source.replace(/^device:/, ''));
    if (generation !== this.generation) {
      stopStream(stream);
      throw new Error('Audio capture was cancelled.');
    }
    const track = stream.getAudioTracks()[0];
    if (!track) {
      stopStream(stream);
      throw new Error('The selected source has no audio track.');
    }

    let context: AudioContext | null = null;
    try {
      context = new AudioContext({ latencyHint: 'interactive' });
      await context.audioWorklet.addModule(workletUrl);
      const input = context.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(context, 'pcm16-capture', {
        processorOptions: { targetRate: TARGET_RATE, chunkMs: CHUNK_MS }
      });
      const silent = context.createGain();
      silent.gain.value = 0;
      node.port.onmessage = (event: MessageEvent<CaptureMessage>) => {
        if (generation === this.generation) this.callbacks.onChunk(event.data.pcm, event.data.level);
      };
      input.connect(node);
      node.connect(silent);
      silent.connect(context.destination);
      if (context.state !== 'running') await context.resume();
      track.addEventListener('ended', () => {
        if (generation === this.generation) {
          this.callbacks.onEnded('The audio source stopped. Check the device, then start listening again.');
        }
      });
      this.stream = stream;
      this.context = context;
      this.node = node;
      return track.label || (source === 'system' ? 'System audio' : 'Audio input');
    } catch (error) {
      stopStream(stream);
      if (context) await context.close().catch(() => undefined);
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.generation += 1;
    const { stream, context, node } = this;
    this.stream = null;
    this.context = null;
    this.node = null;
    if (node) {
      node.port.onmessage = null;
      node.disconnect();
    }
    if (stream) stopStream(stream);
    if (context && context.state !== 'closed') await context.close().catch(() => undefined);
  }
}
