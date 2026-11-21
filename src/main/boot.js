/**
 * Entry point of the packaged app (package.json → "main").
 *
 * One executable runs two apps: KnOwly itself, or KnOwly Settings when it is
 * started with --knowly-settings (preferences.js#openSettingsApp does that in
 * the installed build, where there is no separate settings-app folder to run).
 * From source both still start on their own (npm start / npm run settings).
 */
if (process.argv.includes('--knowly-settings')) {
  require('../../settings-app/main.js');
} else {
  require('./index.js');
}
