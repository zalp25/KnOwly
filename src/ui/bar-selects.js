// Bar (windows/index.html): styled dropdowns. Pickers on the bar are text + chevron,
// quick settings use fields. data-kselect-grow: the window grows for an open menu
// (main-window.js resizeWindowToContent).
document.body.setAttribute('data-kselect-grow', '');
window.KnowlySelect.autoEnhance(document, (s) => (s.closest('.command-item') ? 'plain' : 'field'));
