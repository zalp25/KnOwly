# Archived: first-run onboarding wizard

Archived on 2026-11-21 at the owner's request. The wizard must not open or be
used in any way until the owner decides to bring it back. Nothing in `src/`
or `windows/` references these files, and `archive/` is excluded from builds.

Files (as they were in 0.3.1-alpha.10):
- `onboarding.html` (was `windows/onboarding.html`): the wizard page, old OpenCluely look, not redesigned.
- `onboarding.js` (was `src/ui/onboarding.js`): its script.
- `whisper-installer.js` (was `src/core/whisper-installer.js`): Python venv + Whisper installer used only by the wizard.

What still runs on first start: `src/core/first-run.js#ensureEnv` creates `.env`
from `env.example`, and the sentinel `.knowly-firstrun-completed` is written.
Keys are set in KnOwly Settings or the quick settings on the bar.

To restore (only when the owner asks):
1. Move the three files back.
2. `window.manager.js`: the `onboarding` entry in `WINDOW_CONFIGS`, its case in the
   window options, `showOnboarding()` / `closeOnboarding()`, and skipping
   `setupWindowEventHandlers` for it.
3. `app-controller.js`: `isFirstRun` from `firstRun.getStatus().needsOnboarding`,
   `openOnboarding()`, `firstRunStatus()`, `completeFirstRun()`, `whisperInstaller()`.
4. `ipc.js` + `preload.js`: `get-first-run-status`, `complete-first-run`,
   `close-onboarding`, `detect-whisper`, `install-whisper`, `download-whisper-model`
   and the `install-progress` event.
5. Redesign the page with `src/styles/tokens.css` and add its strings to `src/i18n/dict-*.js`.
