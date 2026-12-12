import type { HotkeyAction } from './types';

export interface HotkeyDefinition {
  action: HotkeyAction;
  accelerator: string;
  label: string;
}

export const HOTKEYS: readonly HotkeyDefinition[] = [
  { action: 'toggleOverlay', accelerator: 'CommandOrControl+Shift+Space', label: 'Show or hide the overlay' },
  { action: 'toggleListening', accelerator: 'CommandOrControl+Shift+L', label: 'Start or stop listening' },
  { action: 'answerNow', accelerator: 'CommandOrControl+Shift+Enter', label: 'Answer now' },
  { action: 'modeInterview', accelerator: 'CommandOrControl+Shift+I', label: 'Interview mode' },
  { action: 'modeDebate', accelerator: 'CommandOrControl+Shift+D', label: 'Debate mode' }
];

export function displayAccelerator(accelerator: string, platform: string): string {
  const mac = platform === 'darwin';
  return accelerator
    .split('+')
    .map((part) => {
      if (part === 'CommandOrControl') return mac ? 'Cmd' : 'Ctrl';
      if (part === 'Shift') return 'Shift';
      return part;
    })
    .join('+');
}

export function acceleratorFor(action: HotkeyAction, platform: string): string {
  const def = HOTKEYS.find((h) => h.action === action);
  return def ? displayAccelerator(def.accelerator, platform) : '';
}
