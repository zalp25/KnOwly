# Archived: the old built-in settings window

Archived on 2026-11-21 (0.4.0-alpha.1) at the owner's request. In the installed
build `Ctrl+,` used to open this small window inside KnOwly instead of KnOwly
Settings. Now both builds open KnOwly Settings: from source the `settings-app`
folder, in the installer the same exe with `--knowly-settings`
(`src/main/boot.js`, `preferences.js#openSettingsApp`). `archive/` is excluded
from builds and nothing in `src/` or `windows/` references these files.

Files (as they were in 0.3.1-alpha.16):
- `settings.html` (was `windows/settings.html`)
- `settings-window.js` (was `src/ui/settings-window.js`)

Still in use and NOT archived: the IPC channels `get-settings` / `save-settings`
(the bar reads and saves the coding language through them) and `show-settings`,
which now opens KnOwly Settings.

To restore (only when the owner asks):
1. Move both files back.
2. `window.manager.js`: `settings` in `WINDOW_CONFIGS` and `SECONDARY_WINDOWS`,
   its case in the window options, `showSettings()` / `hideSettings()`.
3. `ipc.js`: `close-settings`; `show-settings` back to `windowManager.showSettings()`
   plus the `load-settings` push. `preload.js`: `settings-window-shown`
   (RECEIVE_CHANNELS), `close-settings` / `load-settings` (legacy `api` bridge).
