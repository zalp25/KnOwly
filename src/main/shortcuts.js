/**
 * Global hotkeys: the actions from src/core/shortcuts.js with the user's
 * overrides (knowly-settings.json → shortcuts), plus whether each one could
 * actually be registered (another program may already own the combination).
 */
const { globalShortcut } = require('electron');
const Shortcuts = require('../core/shortcuts');
const logger = require('../core/logger').createServiceLogger('HOTKEYS');

class HotkeyRegistry {
  constructor() {
    this.status = {};
    this.overridesJson = '{}';
  }

  /** (Re)register every action. `handlers` maps action id → function. */
  register(handlers, overrides) {
    this.overridesJson = JSON.stringify(overrides || {});
    const combos = Shortcuts.effective(overrides);
    globalShortcut.unregisterAll();
    this.status = {};
    const used = new Set();
    Shortcuts.ACTIONS.forEach((action) => {
      const accelerator = combos[action.id];
      const handler = handlers[action.id];
      if (!accelerator || !handler) {
        this.status[action.id] = { accelerator: '', ok: true };
        return;
      }
      const norm = Shortcuts.normalize(accelerator);
      let ok = false;
      if (!used.has(norm)) {
        try {
          ok = globalShortcut.register(accelerator, handler);
        } catch (error) {
          logger.warn('Invalid shortcut', { accelerator, error: error.message });
        }
      }
      used.add(norm);
      this.status[action.id] = { accelerator, ok };
    });
    logger.debug('Global shortcuts registered', {
      failed: Object.keys(this.status).filter((id) => !this.status[id].ok)
    });
  }

  /** True when the overrides differ from the ones last registered. */
  changed(overrides) {
    return JSON.stringify(overrides || {}) !== this.overridesJson;
  }

  /** Shortcut list for the overlay (ℹ) with registration status. */
  list() {
    return Shortcuts.ACTIONS.map((action) => {
      const status = this.status[action.id] || { accelerator: action.def, ok: true };
      return {
        id: action.id,
        title: action.title,
        group: action.group,
        accelerator: status.accelerator,
        label: Shortcuts.label(status.accelerator),
        ok: status.ok
      };
    });
  }

  unregisterAll() {
    globalShortcut.unregisterAll();
  }
}

module.exports = HotkeyRegistry;
