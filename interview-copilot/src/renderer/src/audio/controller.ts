import type { CopilotApi } from '../../../shared/api';
import { AudioCapture, describeCaptureError } from './capture';

export function installAudioController(api: CopilotApi): void {
  const capture = new AudioCapture({
    onChunk: (pcm, level) => api.audio.chunk(pcm, level),
    onEnded: (message) => api.audio.ended(message)
  });

  let queue: Promise<void> = Promise.resolve();

  api.audio.onCommand((command) => {
    queue = queue
      .then(async () => {
        if (command.type === 'stop') {
          await capture.stop();
          return;
        }
        try {
          const label = await capture.start(command.source);
          api.audio.started(command.requestId, label);
        } catch (error) {
          await capture.stop();
          api.audio.failed(command.requestId, describeCaptureError(error, command.source));
        }
      })
      .catch(() => undefined);
  });

  window.addEventListener('beforeunload', () => {
    void capture.stop();
  });
}
