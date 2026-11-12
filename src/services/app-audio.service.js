/**
 * Listen to ONE program instead of the whole PC sound (Windows 10 2004+).
 *
 * Electron's loopback audio is system-wide only, so this uses a tiny helper
 * (src/native/app-audio-capture.cs) built on the Windows "process loopback"
 * API. It is compiled on first use with the csc.exe that ships with Windows
 * (.NET Framework 4) and streams 16 kHz mono 16-bit PCM over stdout, the same
 * format the renderer sends for system sound.
 */
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('../core/logger').createServiceLogger('APP-AUDIO');

const SOURCE = path.join(__dirname, '..', 'native', 'app-audio-capture.cs');
const CSC_CANDIDATES = [
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
];

class AppAudioService {
  constructor() {
    this.child = null;
    this.binDir = null; // set by main (userData/bin)
    this._remainder = null;
  }

  isSupported() {
    return process.platform === 'win32';
  }

  setBinDir(dir) {
    this.binDir = dir;
  }

  /** Programs with a visible window: [{ name, pid, title }], one per program. */
  listApps() {
    if (!this.isSupported()) return Promise.resolve([]);
    const ps = "Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | " +
      "Select-Object ProcessName, Id, MainWindowTitle | ConvertTo-Json -Compress";
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
        { windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
          if (error) {
            logger.warn('Cannot list programs', { error: error.message });
            resolve([]);
            return;
          }
          let rows = [];
          try {
            const parsed = JSON.parse(stdout || '[]');
            rows = Array.isArray(parsed) ? parsed : [parsed];
          } catch (_) { /* empty */ }
          const own = new Set([process.pid, ...(process.ppid ? [process.ppid] : [])]);
          const byName = new Map();
          for (const r of rows) {
            if (!r || !r.ProcessName || own.has(r.Id)) continue;
            const name = String(r.ProcessName);
            if (/^(electron|knowly|applicationframehost|textinputhost|shellexperiencehost|systemsettings)$/i.test(name)) continue;
            if (!byName.has(name.toLowerCase())) {
              byName.set(name.toLowerCase(), { name, pid: r.Id, title: String(r.MainWindowTitle || '') });
            }
          }
          resolve([...byName.values()].sort((a, b) => a.name.localeCompare(b.name)));
        });
    });
  }

  /** Path of the compiled helper; builds it when missing or outdated. */
  async ensureHelper() {
    const source = fs.readFileSync(SOURCE, 'utf8'); // works inside app.asar too
    const hash = crypto.createHash('sha1').update(source).digest('hex').slice(0, 10);
    const dir = this.binDir || path.join(os.tmpdir(), 'knowly-bin');
    fs.mkdirSync(dir, { recursive: true });
    const exe = path.join(dir, `app-audio-capture-${hash}.exe`);
    if (fs.existsSync(exe)) return exe;

    const csc = CSC_CANDIDATES.find((p) => fs.existsSync(p));
    if (!csc) throw new Error('Не знайдено csc.exe (.NET Framework 4) — він є в кожній Windows 10/11');
    const csPath = path.join(dir, `app-audio-capture-${hash}.cs`);
    fs.writeFileSync(csPath, source, 'utf8');
    await new Promise((resolve, reject) => {
      execFile(csc, ['-nologo', '-optimize', `-out:${exe}`, csPath], { windowsHide: true, timeout: 60000 },
        (error, stdout) => (error ? reject(new Error(`Компіляція не вдалася: ${stdout || error.message}`)) : resolve()));
    });
    logger.info('App audio helper compiled', { exe });
    return exe;
  }

  /** Pid of the program's main window process (its audio children are included). */
  resolvePid(name) {
    const ps = `Get-Process -Name '${String(name).replace(/'/g, "''")}' -ErrorAction SilentlyContinue | ` +
      'Sort-Object @{Expression={$_.MainWindowHandle -ne 0}; Descending=$true} | Select-Object -First 1 -ExpandProperty Id';
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 10000 },
        (error, stdout) => resolve(error ? null : parseInt(String(stdout).trim(), 10) || null));
    });
  }

  /**
   * Start capturing `appName`. onChunk(Buffer) receives 16 kHz mono PCM16.
   * Resolves to { ok, error? }.
   */
  async start(appName, onChunk) {
    this.stop();
    if (!this.isSupported()) return { ok: false, error: 'Лише для Windows' };
    try {
      const pid = await this.resolvePid(appName);
      if (!pid) return { ok: false, error: `Програму «${appName}» не запущено` };
      const exe = await this.ensureHelper();
      const child = spawn(exe, [String(pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      this.child = child;
      this._remainder = null;
      child.stdout.on('data', (data) => {
        // Keep 16-bit samples aligned across pipe reads.
        let buf = this._remainder ? Buffer.concat([this._remainder, data]) : data;
        this._remainder = null;
        if (buf.length % 2) {
          this._remainder = buf.subarray(buf.length - 1);
          buf = buf.subarray(0, buf.length - 1);
        }
        if (buf.length) onChunk(buf);
      });
      child.stderr.on('data', (d) => logger.info('helper', { message: String(d).trim() }));
      child.on('exit', (code) => {
        if (this.child === child) this.child = null;
        if (code) logger.warn('App audio helper exited', { code, app: appName });
      });
      child.on('error', (error) => logger.warn('App audio helper failed', { error: error.message }));
      logger.info('Listening to program', { app: appName, pid });
      return { ok: true, pid };
    } catch (error) {
      logger.warn('Cannot listen to program', { app: appName, error: error.message });
      return { ok: false, error: error.message };
    }
  }

  stop() {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try { child.stdin.end(); } catch (_) { /* ignore */ }
    setTimeout(() => { try { child.kill(); } catch (_) { /* already gone */ } }, 500);
  }
}

module.exports = new AppAudioService();
