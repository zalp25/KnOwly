#!/usr/bin/env node
/**
 * Release notes for a version from CHANGELOG.md (used by .github/workflows/release.yml).
 *   node scripts/release-notes.js 0.5.0 > notes.md
 * Prints the "## <version> — date" section. For a final version (no "-") the
 * pre-release entries of the same line (## 0.5.0-alpha.N) are not repeated:
 * the final entry is expected to sum them up. Exit code 1 when nothing is found.
 */
const fs = require('fs');
const path = require('path');

function sectionFor(changelog, version) {
  const text = changelog.replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## ${version} `) || l === `## ${version}`);
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n').trim();
}

if (require.main === module) {
  const version = String(process.argv[2] || '').replace(/^v/, '');
  const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  const notes = version && sectionFor(changelog, version);
  if (!notes) {
    process.stderr.write(`No CHANGELOG entry for ${version}\n`);
    process.exit(1);
  }
  process.stdout.write(notes + '\n');
}

module.exports = { sectionFor };
