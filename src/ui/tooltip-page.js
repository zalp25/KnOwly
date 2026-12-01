// Tooltip window (windows/tooltip.html): window.renderTip(text) → size, called by window.manager.js.
window.renderTip = (text) => {
  const tip = document.getElementById('tip');
  tip.textContent = text;
  const r = tip.getBoundingClientRect();
  return { width: r.width, height: r.height };
};
