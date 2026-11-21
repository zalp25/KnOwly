// Chat additions (KnOwly): screenshot attachments, voice text inserted into the
// input, the "voice request pending" bar and a single send path.
// Loaded after chat.html's inline script, so it uses its globals
// (messageInput, addMessage, scheduleThinkingIndicator, autoGrow, whysperAPI).
(function () {
  const api = window.electronAPI;
  const attachmentsEl = document.getElementById('attachments');
  const pendingEl = document.getElementById('voicePending');
  const pendingText = document.getElementById('voicePendingText');
  const pendingBar = document.getElementById('voicePendingBar');
  let attachments = []; // [{ dataUrl, mimeType }]

  function renderAttachments() {
    // Main keeps a copy: a voice request sent straight to the AI takes the
    // attached screenshots with it (src/main/answers.js).
    if (api && api.setChatAttachments) api.setChatAttachments(attachments);
    attachmentsEl.innerHTML = '';
    attachments.forEach((a, i) => {
      const box = document.createElement('div');
      box.className = 'attachment';
      box.title = 'Скріншот буде надіслано разом з повідомленням';
      const img = document.createElement('img');
      img.src = a.dataUrl;
      const rm = document.createElement('button');
      rm.textContent = '✕';
      rm.title = 'Прибрати';
      rm.addEventListener('click', () => { attachments.splice(i, 1); renderAttachments(); });
      box.append(img, rm);
      attachmentsEl.appendChild(box);
    });
    attachmentsEl.classList.toggle('has-items', attachments.length > 0);
  }

  function addAttachment(dataUrl, mimeType) {
    if (!dataUrl) return;
    attachments.push({ dataUrl, mimeType: mimeType || 'image/png' });
    renderAttachments();
    messageInput.focus();
  }

  // Single send path for the button, Enter and Ctrl+Shift+Enter.
  window.knowlySend = async function knowlySend() {
    const text = messageInput.value.trim();
    if (!text && !attachments.length) return;
    const images = attachments;
    attachments = [];
    renderAttachments();
    messageInput.value = '';
    if (typeof autoGrow === 'function') autoGrow(messageInput);
    addMessage(images.length ? `[скріншот ×${images.length}]  ${text}`.trim() : text, 'user');
    if (typeof scheduleThinkingIndicator === 'function') scheduleThinkingIndicator(300);
    try {
      if (images.length && api.sendChatWithImages) {
        await api.sendChatWithImages({ text, images });
      } else if (api.sendChatMessage) {
        await api.sendChatMessage(text);
      }
    } catch (error) {
      console.error('Failed to send chat message:', error);
    }
  };

  // Paste an image from the clipboard (Ctrl+V)
  messageInput.addEventListener('paste', (e) => {
    const items = (e.clipboardData && e.clipboardData.items) || [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (!file) continue;
        e.preventDefault();
        const reader = new FileReader();
        reader.onload = () => addAttachment(reader.result, item.type);
        reader.readAsDataURL(file);
      }
    }
  });

  const shotBtn = document.getElementById('shotButton');
  if (shotBtn) shotBtn.addEventListener('click', () => api.takeScreenshot && api.takeScreenshot('input'));

  if (!api) return;
  if (api.onChatAttachImage) api.onChatAttachImage((_e, data) => addAttachment(data && data.dataUrl, data && data.mimeType));
  if (api.onChatInsertText) {
    api.onChatInsertText((_e, data) => {
      const text = (data && data.text) || '';
      if (!text) return;
      const cur = messageInput.value.trimEnd();
      messageInput.value = cur ? `${cur} ${text}` : text;
      if (typeof autoGrow === 'function') autoGrow(messageInput);
      messageInput.focus();
      messageInput.setSelectionRange(messageInput.value.length, messageInput.value.length);
      if (window.knowlyGlass) window.knowlyGlass.toast('Голосовий запит у полі вводу — допишіть і натисніть Enter');
    });
  }
  if (api.onChatSubmit) api.onChatSubmit(() => window.knowlySend());
  // A voice request took the attached screenshots with it.
  if (api.onChatAttachmentsSent) {
    api.onChatAttachmentsSent((_e, data) => {
      attachments = [];
      renderAttachments();
      const n = (data && data.count) || 0;
      if (n && window.knowlyGlass) window.knowlyGlass.toast(`Скріншоти (${n}) надіслано разом з голосовим запитом`);
    });
  }

  // "Voice request will be sent in N s" bar with a shrinking progress line
  let pendingAnim = null;
  if (api.onVoicePending) {
    api.onVoicePending((_e, data) => {
      const text = ((data && data.text) || '').replace(/^\[[^\]]+\]:\s*/gm, '').replace(/\n+/g, ' ').trim();
      if (pendingAnim) { pendingAnim.cancel(); pendingAnim = null; }
      if (!text) { pendingEl.classList.remove('show'); return; }
      const where = data.mode === 'input' ? 'у поле вводу' : 'до ШІ';
      // The spoken text stays as is; the countdown is interface text (translated)
      const said = document.createElement('span');
      said.className = 'vp-said';
      said.textContent = text;
      const when = document.createElement('span');
      when.className = 'vp-when';
      when.textContent = `${where} через ${(data.pauseMs / 1000).toFixed(1)} с`;
      pendingText.replaceChildren(said, when);
      pendingEl.classList.add('show');
      pendingAnim = pendingBar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }],
        { duration: data.pauseMs || 1000, fill: 'forwards' });
    });
  }
  const pendingSend = document.getElementById('voicePendingSend');
  if (pendingSend) pendingSend.addEventListener('click', () => api.sendVoiceNow && api.sendVoiceNow());
})();
