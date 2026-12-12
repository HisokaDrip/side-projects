import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Logger {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
};

function formatDetail(detail: unknown): string {
  if (detail === undefined) return '';
  if (detail instanceof Error) return ` ${detail.name}: ${detail.message}${detail.stack ? `\n${detail.stack}` : ''}`;
  try {
    return ` ${JSON.stringify(detail)}`;
  } catch {
    return ` ${String(detail)}`;
  }
}

export function createFileLogger(directory: string, mirrorToConsole: boolean, maxBytes = 2_000_000): Logger & { file: string } {
  const file = join(directory, 'main.log');
  let usable = true;
  try {
    mkdirSync(directory, { recursive: true });
  } catch {
    usable = false;
  }

  const rotate = (): void => {
    try {
      if (existsSync(file) && statSync(file).size > maxBytes) {
        const previous = join(directory, 'main.old.log');
        rmSync(previous, { force: true });
        renameSync(file, previous);
      }
    } catch {
      usable = existsSync(directory);
    }
  };
  rotate();

  const write = (level: string, message: string, detail?: unknown): void => {
    const line = `${new Date().toISOString()} ${level} ${message}${formatDetail(detail)}\n`;
    if (mirrorToConsole) process.stdout.write(line);
    if (!usable) return;
    try {
      appendFileSync(file, line);
    } catch {
      usable = false;
    }
  };

  return {
    file,
    info: (message, detail) => write('INFO', message, detail),
    warn: (message, detail) => write('WARN', message, detail),
    error: (message, detail) => write('ERROR', message, detail)
  };
}
