#!/usr/bin/env node
/**
 * Cross-platform launcher (replaces `env -u ELECTRON_RUN_AS_NODE electron .`,
 * which only works on Unix shells).
 *
 * ELECTRON_RUN_AS_NODE=1 (set e.g. by VS Code's integrated terminal) makes
 * Electron behave like plain Node with no windows, so we drop it here.
 *
 * Usage: node scripts/start.js [extra electron args]
 */
const { spawn } = require('child_process');
const path = require('path');

// When required from Node, the `electron` package exports the binary path.
const electronBinary = require('electron');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const appDir = path.join(__dirname, '..');
const child = spawn(electronBinary, [appDir, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env
});

child.on('error', (error) => {
  console.error('Failed to launch Electron:', error.message);
  process.exit(1);
});

child.on('close', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
