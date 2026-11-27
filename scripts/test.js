#!/usr/bin/env node
/**
 * Runs the unit tests: every test/*.test.js through the Node test runner.
 * (A directory or glob argument behaves differently across Node 20 / 22 / 24,
 * so the files are listed here.)
 *
 * Usage: node scripts/test.js [name filter]
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = path.join(__dirname, '..', 'test');
const filter = (process.argv[2] || '').toLowerCase();
const files = fs.readdirSync(dir)
  .filter((f) => f.endsWith('.test.js') && f.toLowerCase().includes(filter))
  .sort()
  .map((f) => path.join(dir, f));

if (!files.length) {
  console.error('No test files found');
  process.exit(1);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env });
process.exit(result.status === null ? 1 : result.status);
