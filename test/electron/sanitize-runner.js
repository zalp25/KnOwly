// Electron main script for test/sanitizer.test.js: loads src/ui/lib/safe-html.js
// in a hidden, sandboxed window (it needs a real DOM), sanitizes the cases from
// argv[2] (JSON file) and prints the results as one JSON line, then quits.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const casesFile = process.argv[process.argv.length - 1];
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  try {
    const cases = JSON.parse(fs.readFileSync(casesFile, 'utf8'));
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
    await win.loadFile(path.join(__dirname, 'sanitize.html'));
    const out = await win.webContents.executeJavaScript(
      `JSON.stringify(${JSON.stringify(cases)}.map((html) => window.KnowlySafeHtml.sanitize(html)))`
    );
    process.stdout.write(`RESULT ${out}\n`);
    app.exit(0);
  } catch (error) {
    process.stdout.write(`ERROR ${error.message}\n`);
    app.exit(1);
  }
});
