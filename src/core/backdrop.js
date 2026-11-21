/**
 * Windows 11 system backdrops (BrowserWindow backgroundMaterial) for the
 * chat and answer windows and for KnOwly Settings. Main process only.
 *
 * Platform facts this relies on (checked on Electron 29, Windows 11):
 * - only non-transparent windows with thickFrame get a backdrop (and then
 *   Windows also draws their rounded corners and shadow);
 * - `transparent` cannot change at runtime, so the overlay windows pick
 *   their material at creation (a new choice applies after a restart);
 * - Acrylic blurs only while the window is active; otherwise Windows shows
 *   its flat fallback colour. Mica is a tint of the wallpaper either way.
 */
const os = require('os');

const MIN_BUILD = 22621; // Windows 11 22H2: first build with DWMWA_SYSTEMBACKDROP_TYPE

function supportsSystemBackdrop() {
  if (process.platform !== 'win32') return false;
  const build = Number(String(os.release()).split('.')[2]);
  return Number.isFinite(build) && build >= MIN_BUILD;
}

/** 'acrylic' | 'mica' when the look asks for one and this system can draw it, else null. */
function backdropFor(look) {
  const material = look && look.material;
  if (material !== 'acrylic' && material !== 'mica') return null;
  return supportsSystemBackdrop() ? material : null;
}

module.exports = { MIN_BUILD, supportsSystemBackdrop, backdropFor };
