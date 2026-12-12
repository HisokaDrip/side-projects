import { desktopCapturer, webContents } from 'electron';
import type { Session, WebContents } from 'electron';
import type { Logger } from './log';

export function installMediaHandlers(
  session: Session,
  owns: (contents: WebContents | null | undefined) => boolean,
  logger: Logger
): void {
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (!owns(contents)) {
      callback(false);
      return;
    }
    if (permission === 'media') {
      const types = 'mediaTypes' in details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
      callback(types.length > 0 && types.every((type) => type === 'audio'));
      return;
    }
    callback(permission === 'display-capture');
  });

  session.setPermissionCheckHandler(
    (contents, permission) => owns(contents) && (permission === 'media' || permission === 'display-capture')
  );

  session.setDisplayMediaRequestHandler((request, callback) => {
    const requester = request.frame ? webContents.fromFrame(request.frame) : undefined;
    if (!owns(requester) || process.platform !== 'win32' || !request.audioRequested) {
      callback(null);
      return;
    }
    desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        const screen = sources[0];
        if (!screen) {
          callback(null);
          return;
        }
        callback({ video: screen, audio: 'loopback' });
      })
      .catch((error: unknown) => {
        logger.error('system audio request failed', error);
        callback(null);
      });
  });
}
