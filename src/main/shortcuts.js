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
    this.clickThrough = false; // actions with when: 'clickThrough' are registered only then
    this.handlers = {};
  }

  /** Click-through on / off: (un)register the actions that only work then. */
  setClickThrough(on) {
    if (this.clickThrough === !!on) return;
    this.clickThrough = !!on;
    Shortcuts.ACTIONS.filter((a) => a.when === 'clickThrough').forEach((action) => {
      const status = this.status[action.id];
      const handler = this.handlers[action.id];
      if (!status || !status.accelerator || !handler) return;
      if (this.clickThrough) {
        let ok = false;
        try { ok = globalShortcut.register(status.accelerator, handler); } catch (_) { /* invalid */ }
        this.status[action.id] = { ...status, ok };
      } else {
        try { globalShortcut.unregister(status.accelerator); } catch (_) { /* not registered */ }
        this.status[action.id] = { ...status, ok: true };
      }
    });
  }

  /** (Re)register every action. `handlers` maps action id → function. */
  register(handlers, overrides) {
    this.overridesJson = JSON.stringify(overrides || {});
    this.handlers = handlers || {};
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
      // only while clicks go through the windows (setClickThrough)
      if (action.when === 'clickThrough' && !this.clickThrough) {
        used.add(norm);
        this.status[action.id] = { accelerator, ok: true };
        return;
      }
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
