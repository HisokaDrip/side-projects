export const IPC = {
  settingsGet: 'settings:get',
  settingsSaveProfile: 'settings:save-profile',
  settingsSavePrefs: 'settings:save-prefs',
  settingsSetKey: 'settings:set-key',
  settingsClearKey: 'settings:clear-key',
  settingsTestKey: 'settings:test-key',
  settingsChanged: 'settings:changed',

  sessionGet: 'session:get',
  sessionStart: 'session:start',
  sessionStop: 'session:stop',
  sessionAnswerNow: 'session:answer-now',
  sessionSetMode: 'session:set-mode',
  sessionClear: 'session:clear',
  sessionState: 'session:state',

  audioCommand: 'audio:command',
  audioStarted: 'audio:started',
  audioFailed: 'audio:failed',
  audioEnded: 'audio:ended',
  audioChunk: 'audio:chunk',
  audioLevel: 'audio:level',

  overlayGet: 'overlay:get',
  overlayState: 'overlay:state',
  overlayToggle: 'overlay:toggle',
  overlayHide: 'overlay:hide',
  overlaySetInteractive: 'overlay:set-interactive',
  overlayDragStart: 'overlay:drag-start',
  overlayDragMove: 'overlay:drag-move',
  overlayResize: 'overlay:resize',
  overlayResetPosition: 'overlay:reset-position',

  hotkeysGet: 'hotkeys:get',
  toast: 'app:toast',
  openExternal: 'app:open-external',
  openLogs: 'app:open-logs'
} as const;

export const EXTERNAL_LINKS = {
  deepgramConsole: 'https://console.deepgram.com/',
  anthropicConsole: 'https://console.anthropic.com/settings/keys',
  blackhole: 'https://existential.audio/blackhole/'
} as const;

export type ExternalLink = keyof typeof EXTERNAL_LINKS;
