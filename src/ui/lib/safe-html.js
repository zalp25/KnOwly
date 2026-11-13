/**
 * Sanitizer for HTML built from AI answers (markdown.js output).
 *
 * markdown.js escapes raw HTML, but links and images keep whatever URL the
 * text had, e.g. [x](javascript:...). An answer can be steered by text on a
 * screenshot or in a knowledge base, and a script running in a KnOwly window
 * could call electronAPI. So: only an allow-list of tags and attributes
 * survives, and URLs must be http(s), mailto or inline images.
 *
 *   KnowlySafeHtml.sanitize(html)  -> safe HTML string
 *   KnowlySafeHtml.escape(text)    -> text with &<>"' escaped
 */
(function (global) {
  const ALLOWED_TAGS = new Set([
    'a', 'b', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'hr', 'i', 'img', 'kbd', 'li', 'ol', 'p', 'pre', 's', 'span', 'strong', 'sub', 'sup',
    'table', 'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul'
  ]);
  const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math', 'form', 'link', 'meta']);
  const ALLOWED_ATTRS = new Set(['href', 'src', 'alt', 'title', 'class', 'colspan', 'rowspan', 'align']);
  const SAFE_URL = /^(https?:|mailto:|#)/i;
  const SAFE_IMG = /^(https?:|data:image\/(png|jpe?g|gif|webp);)/i;

  function escape(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function cleanNode(node) {
    Array.from(node.childNodes).forEach((child) => {
      if (child.nodeType === Node.COMMENT_NODE) {
        child.remove();
        return;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      const tag = child.tagName.toLowerCase();
      if (DROP_WITH_CONTENT.has(tag)) {
        child.remove();
        return;
      }
      if (!ALLOWED_TAGS.has(tag)) {
        cleanNode(child);
        child.replaceWith(...Array.from(child.childNodes)); // keep the text
        return;
      }
      Array.from(child.attributes).forEach((attr) => {
        const name = attr.name.toLowerCase();
        const value = attr.value.trim();
        const ok = ALLOWED_ATTRS.has(name) &&
          !(name === 'href' && !SAFE_URL.test(value)) &&
          !(name === 'src' && !SAFE_IMG.test(value));
        if (!ok) child.removeAttribute(attr.name);
      });
      if (tag === 'a') child.setAttribute('rel', 'noopener noreferrer');
      cleanNode(child);
    });
  }

  function sanitize(html) {
    const template = document.createElement('template');
    template.innerHTML = String(html == null ? '' : html);
    cleanNode(template.content);
    return template.innerHTML;
  }

  global.KnowlySafeHtml = { sanitize, escape };
})(window);
