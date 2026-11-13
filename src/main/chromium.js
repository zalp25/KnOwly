/**
 * Chromium command-line switches. Must run before the app is ready.
 */
function applyChromiumSwitches(app) {
  // Linux: Chromium's GPU process crashes on many setups (Wayland, missing or
  // broken Mesa/NVIDIA drivers, Docker, headless) with "GPU process isn't
  // usable", killing the app and leaving orphan helpers that exhaust the X11
  // client limit. KnOwly's UI is light enough to render on the CPU.
  if (process.platform === 'linux') {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-gpu-compositing');
    app.commandLine.appendSwitch('disable-software-rasterizer');
    app.commandLine.appendSwitch('disable-gpu-sandbox');
    app.commandLine.appendSwitch('in-process-gpu');
  }

  // Keep Chromium noise out of the terminal; app logs still go through Winston.
  app.commandLine.appendSwitch('log-level', '3');
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-domain-reliability');
  app.commandLine.appendSwitch('no-pings');
}

module.exports = { applyChromiumSwitches };
