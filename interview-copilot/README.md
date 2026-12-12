# Interview Copilot

A desktop app for live calls on Zoom, Meet, Teams or Discord. It transcribes what the other person says with Deepgram and streams a short reply you can say out loud into a small overlay. The overlay stays on top and is left out of screen shares.

- **Interview mode** answers the latest question as you, in at most three sentences, using your role, company, resume and notes.
- **Debate mode** starts each reply with `INTERRUPT` (a counterpoint worth saying now, red border) or `WAIT` (what to say when they finish, amber border).

Only the other side of the call is transcribed: the app listens to what your computer plays, not to your microphone.

## What you need

- Node.js 20 or newer, to build it
- A Deepgram API key: [console.deepgram.com](https://console.deepgram.com)
- Anthropic access: run `ant auth login` once (Anthropic CLI, browser sign-in), or create an API key at [console.anthropic.com/settings/keys](https://console.anthropic.com/settings/keys) and paste it into Settings

Keys can also come from the `DEEPGRAM_API_KEY` and `ANTHROPIC_API_KEY` environment variables. A key saved in Settings takes precedence.

## Run it

```
npm install
npm run dev
```

On Windows, `dev.bat` does the same thing.

## Build an installer

| Platform | Command | Output in `dist/` |
| --- | --- | --- |
| Windows | double-click `build.bat`, or `npm run build:win` | `Interview-Copilot-Setup-<version>.exe` (lets you pick the install folder) |
| macOS | `npm run build:mac` on a Mac | DMGs for Intel and Apple Silicon |
| Linux | `npm run build:linux` | AppImage |

`build.bat` checks for Node.js, installs dependencies, builds the installer and opens `dist`.

The builds are not code-signed. Windows SmartScreen will warn on first run: click More info, then Run anyway. The macOS build is ad-hoc signed so it runs on the Mac that built it. To share a Mac build with others, set `mac.identity` in `electron-builder.yml` to your Developer ID and notarize it.

## First run

1. **Settings.** Paste the Deepgram key; it is tested when you save. Paste an Anthropic key, or skip that if you used `ant auth login`. Pick what to listen to.
2. **Profile.** Fill in the role, company, your resume as plain text, and any notes (the job description, numbers to remember, the side you argue in a debate).
3. **Live.** Click Start listening. The overlay opens in the top-right corner, and answers start appearing when the other person stops talking.

## Capturing the other side of the call

- **Windows:** choose *System audio*. It records everything your PC plays through the default output device. Keep the call app on that device.
- **macOS:** apps can't record system audio without a driver. Install [BlackHole 2ch](https://existential.audio/blackhole/). In Audio MIDI Setup, create a Multi-Output Device containing your speakers or headphones plus BlackHole, and make it the system output. Then choose *BlackHole 2ch* in Settings. macOS asks for microphone permission the first time.
- **Linux:** choose the *Monitor of ...* source for your speakers or headphones.

## Hotkeys

| Keys | Action |
| --- | --- |
| Ctrl+Shift+Space | Show or hide the overlay |
| Ctrl+Shift+L | Start or stop listening |
| Ctrl+Shift+Enter | Answer now: stop waiting for a pause and answer what was heard |
| Ctrl+Shift+I | Interview mode |
| Ctrl+Shift+D | Debate mode |

On macOS, use Cmd instead of Ctrl. The hotkeys are global, so while the app runs they replace the same shortcuts in other apps; Ctrl+Shift+I, for example, no longer opens browser DevTools. If another app already owns a shortcut, the Live tab marks it as unavailable.

## The overlay

- On Windows and macOS, clicks pass through the overlay to the window underneath, except on its header and resize corner. Hover over the header to use its buttons or drag it, and resize the overlay from the bottom-right corner. On Linux the overlay takes clicks like a normal window.
- It is left out of screen sharing and recordings on Windows 10 version 2004 or later and on macOS. This uses the operating system's capture-exclusion flag, which Linux doesn't have. Turn it off under Settings, Overlay and privacy, if you want it to appear in your own recordings.
- Its position, size and font size are remembered.
- Closing the main window hides it to the system tray, which also removes its taskbar button. The overlay and listening keep running. Click the tray icon to bring the window back, or right-click it to start or stop listening, toggle the overlay or quit.

## Models

Claude Haiku 5.5 is the default because it starts answering fastest. Claude Sonnet 5.5 can be picked in Settings. Sonnet requests turn on Anthropic's server-side fallback: if Sonnet declines a request, it is retried on a fallback model instead of failing. The prompt keeps answers to three sentences and 55 words, and the last six exchanges are sent with each question for context.

## Privacy

- API keys are encrypted with the operating system's key store: DPAPI on Windows, Keychain on macOS, and libsecret or KWallet on Linux when a keyring is running. They stay in the main process and are never sent to the app's windows.
- While you are listening, audio streams to Deepgram. Each finished question, your profile and the recent exchanges go to Anthropic. Nothing is recorded to disk.
- Settings, Data shows the data folder. The log at `logs/main.log` in that folder records app events and errors, never transcripts or keys.

## Troubleshooting

| Problem | What to try |
| --- | --- |
| "Deepgram rejected the API key" | Paste the key again in Settings and click Test. |
| The level meter stays flat | You picked the wrong source. On Windows, check that the call plays through the default output device. On macOS, check that the Multi-Output Device is the system output. |
| Words appear but no answers | Check the Anthropic key with Test in Settings, or run `ant auth login` again. Error messages appear on the overlay. |
| Transcripts are wrong | Set the call language in Settings, and add names and jargon under Key terms. |
| The overlay is missing | Press Ctrl+Shift+Space, or click Reset overlay position in Settings if it was on a monitor that is now disconnected. |
| A hotkey is marked unavailable | Another app registered it. Close that app and restart Interview Copilot. |
| Anything else | Settings, Open logs. |

## Development

```
npm test           # unit tests, with mock Deepgram and Anthropic servers
npm run test:e2e   # runs the built app with a fake 440 Hz input and the same mock servers
npm run typecheck
```

On Linux without a display, run the end-to-end tests under `xvfb-run -a`.

- `src/main`: settings, the Deepgram client, the answer engine, the call session, windows, hotkeys and IPC
- `src/preload`: the `window.copilot` bridge
- `src/renderer`: the React UI for the main window and the overlay, plus the audio capture worklet
- `src/shared`: types, prompt building, transcript assembly and PCM helpers
