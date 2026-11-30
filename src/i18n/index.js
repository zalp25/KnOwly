// Main process: the translator with every dictionary loaded (pages load the
// dict-*.js files as <script>s after src/core/i18n.js).
const I18n = require('../core/i18n');
require('./dict-1');
require('./dict-2');
require('./dict-3');
require('./dict-4');

module.exports = I18n;
