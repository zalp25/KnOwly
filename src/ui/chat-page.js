// Chat window (windows/chat.html): messages, streaming answers, input, attachments, voice.
// Moved out of the page so its CSP needs no 'unsafe-inline' for scripts.
// Use electronAPI from preload script instead of direct require
const whysperAPI = window.electronAPI;

const chatMessages = document.getElementById('chatMessages');
const recordingIndicator = document.getElementById('recordingIndicator');
const messageInput = document.getElementById('messageInput');
const sendButton = document.getElementById('sendButton');
const micButton = document.getElementById('micButton');
const chatContainer = document.getElementById('chatContainer');
const listeningIndicator = document.getElementById('listeningIndicator');
const listeningDuration = document.getElementById('listeningDuration');
const interimOverlay = document.getElementById('interimOverlay');
const clearHistoryBtn = document.getElementById('clearHistoryBtn');

let isRecording = false;
let isInteractive = true;
let listeningStartTime = null;
let listeningTimer = null;
let speechAvailable = false;

// Chat persistence and deduplication
const CHAT_HISTORY_KEY = 'knowly_chat_history_v1';
// Key used before the rename to KnOwly (kept only to migrate old history)
const LEGACY_CHAT_HISTORY_KEY = 'opencluely_chat_history_v1';
let chatHistory = [];
const recentResponseHashes = new Set();
const RECENT_HASH_LIMIT = 50;

function hashString(str) {
  try {
    let h = 2166136261 >>> 0; // FNV-1a
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  } catch (_) {
    return String(str?.length || 0);
  }
}

function saveHistory() {
  try {
    localStorage.setItem(CHAT_HISTORY_KEY, JSON.stringify(chatHistory.slice(-500)));
  } catch (e) {
    console.warn('Failed to save history', e);
  }
}

function loadHistory() {
  try {
    let raw = localStorage.getItem(CHAT_HISTORY_KEY);
    if (!raw) {
      // Migrate history saved under the pre-rename key
      raw = localStorage.getItem(LEGACY_CHAT_HISTORY_KEY);
      if (raw) {
        localStorage.setItem(CHAT_HISTORY_KEY, raw);
        localStorage.removeItem(LEGACY_CHAT_HISTORY_KEY);
      }
    }
    if (!raw) return;
    const items = JSON.parse(raw);
    if (Array.isArray(items)) {
      chatHistory = items;
      // Render
      items.forEach(item => {
        if (item.kind === 'message') {
          addMessage(item.text, item.type, true);
        } else if (item.kind === 'snippet') {
          addCodeSnippet(item.language, item.code, true);
        }
      });
    }
  } catch (e) {
    console.warn('Failed to load history', e);
  }
}

function clearChatHistory(skipConfirm = false) {
  if (!skipConfirm) {
    const ok = confirm('Clear chat history?');
    if (!ok) return;
  }
  chatHistory = [];
  saveHistory();
  // Clear DOM
  if (chatMessages) chatMessages.innerHTML = '';
}

function applyMicVisibility() {
  if (micButton) {
    micButton.style.display = speechAvailable ? '' : 'none';
  }
}

async function initSpeechAvailability() {
  try {
    if (window.electronAPI && window.electronAPI.getSpeechAvailability) {
      speechAvailable = await window.electronAPI.getSpeechAvailability();
      applyMicVisibility();
    }
  } catch (e) {
    speechAvailable = false;
    applyMicVisibility();
  }
}

// Listen for availability changes
if (whysperAPI && whysperAPI.onSpeechAvailability) {
  whysperAPI.onSpeechAvailability((event, data) => {
    speechAvailable = !!(data && data.available);
    applyMicVisibility();
  });
}

// Clear on session-cleared from main
if (whysperAPI && whysperAPI.onSessionCleared) {
  whysperAPI.onSessionCleared(() => {
    clearChatHistory(true);
  });
}

// Initialize availability and history
loadHistory();
initSpeechAvailability();

// Basic message function with markdown support for assistant messages
function addMessage(text, type = 'user', skipPersist = false) {
  if (!chatMessages) {
    console.error('Chat messages element not found!');
    return;
  }

  const messageDiv = document.createElement('div');
  messageDiv.className = `message ${type}`;

  const timeDiv = document.createElement('div');
  timeDiv.className = 'message-time';
  timeDiv.textContent = chatTime();

  const textDiv = document.createElement('div');
  textDiv.className = 'message-text';
  
  if (type === 'user') lastUserQuestion = String(text || '').replace(/^\[скріншот ×\d+\]\s*/, '');
  // Format assistant messages as markdown
  if (type === 'assistant') {
    textDiv.innerHTML = formatMarkdown(text);
  } else if (type === 'user' && /^\[скріншот ×\d+\]/.test(String(text || ''))) {
    // "[скріншот ×2] question" → a camera chip + the question
    const [, count, rest] = /^\[скріншот ×(\d+)\]\s*([\s\S]*)$/.exec(String(text));
    const chip = document.createElement('span');
    chip.className = 'shot-chip';
    const icon = document.createElement('i');
    icon.className = 'fas fa-camera';
    chip.append(icon, document.createTextNode(Number(count) > 1 ? `Скріншоти: ${count}` : 'Скріншот'));
    textDiv.append(chip, document.createTextNode(rest));
  } else {
    textDiv.textContent = text;
  }

  messageDiv.appendChild(timeDiv);
  messageDiv.appendChild(textDiv);

  chatMessages.appendChild(messageDiv);
  chatMessages.scrollTop = chatMessages.scrollHeight;

  if (!skipPersist) {
    chatHistory.push({ kind: 'message', type, text });
    saveHistory();
  }
}

// AI text -> sanitized HTML with KaTeX formulas (src/ui/lib/mathrender.js).
function formatMarkdown(text) {
  return window.KnowlyMath.renderMarkdown(text);
}

// Thinking panel: at most one, and an answer that arrives before the
// delayed panel appears cancels it (no panel left behind).
let thinkingTimer = null;
function scheduleThinkingIndicator(delayMs) {
  clearTimeout(thinkingTimer);
  thinkingTimer = setTimeout(() => {
    thinkingTimer = null;
    showThinkingIndicator();
  }, delayMs);
}

// Show thinking indicator
function showThinkingIndicator() {
  hideThinkingIndicator();
  const thinkingDiv = document.createElement('div');
  thinkingDiv.className = 'message assistant thinking';
  thinkingDiv.id = 'thinking-indicator';

  const timeDiv = document.createElement('div');
  timeDiv.className = 'message-time';
  timeDiv.textContent = chatTime();

  const textDiv = document.createElement('div');
  textDiv.className = 'message-text thinking-dots';
  textDiv.innerHTML = '<span class="dot">•</span><span class="dot">•</span><span class="dot">•</span>';

  thinkingDiv.appendChild(timeDiv);
  thinkingDiv.appendChild(textDiv);

  chatMessages.appendChild(thinkingDiv);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

// Hide thinking indicator
function hideThinkingIndicator() {
  clearTimeout(thinkingTimer);
  thinkingTimer = null;
  document.querySelectorAll('#thinking-indicator').forEach((el) => el.remove());
}

// Minimalist Listening Animation Functions
function showListeningAnimation() {
  if (listeningIndicator) {
    listeningIndicator.classList.add('active');

    // Start timer
    listeningStartTime = Date.now();
    listeningTimer = setInterval(() => {
      if (listeningStartTime && listeningDuration) {
        const elapsed = Math.floor((Date.now() - listeningStartTime) / 1000);
        listeningDuration.textContent = `${elapsed}s`;
      }
    }, 1000);
  }
}

function hideListeningAnimation() {
  if (listeningIndicator) {
    listeningIndicator.classList.remove('active');
  }

  // Hide interim overlay
  if (interimOverlay) {
    interimOverlay.classList.remove('active');
  }

  // Clear timer
  if (listeningTimer) {
    clearInterval(listeningTimer);
    listeningTimer = null;
  }

  listeningStartTime = null;
}

function showInterimText(text) {
  if (!interimOverlay) return;

  if (text && text.trim()) {
    interimOverlay.textContent = text;
    interimOverlay.classList.add('active');
  } else {
    interimOverlay.classList.remove('active');
  }
}

// Recording Event Handlers
function handleRecordingStarted() {
  isRecording = true;

  if (recordingIndicator) {
    recordingIndicator.style.display = 'block';
  }
  if (micButton) {
    micButton.classList.add('recording');
  }

  showListeningAnimation();
}

function handleRecordingStopped() {
  isRecording = false;

  if (recordingIndicator) {
    recordingIndicator.style.display = 'none';
  }
  if (micButton) {
    micButton.classList.remove('recording');
  }

  hideListeningAnimation();
  addMessage('Stopped Listening', 'system');
}

// Main sends this only for a voice request it is really sending (never
// for text inserted into the input box), so the thinking panel always
// has an answer coming that removes it.
function handleTranscription(text) {
  if (text && typeof text === 'string' && text.trim().length > 0) {
    // Hide listening animation first
    hideListeningAnimation();

    // Show transcribed text with slight delay for smooth transition
    setTimeout(() => {
      addMessage(text.trim(), 'transcription');
    }, 200);
    scheduleThinkingIndicator(500);
  } else {
    console.warn('Invalid or empty transcription text - ignoring:', text);
  }
}

// Helpers to capture AI response into chat (text + snippets)
function extractCodeBlocks(text) {
  if (!text) return [];
  const blocks = [];
  const regex = /(```|~~~)([^\n]*)\n([\s\S]*?)\1/g; // supports ```lang and ~~~lang
  let match;
  while ((match = regex.exec(text)) !== null) {
    const info = (match[2] || '').trim();
    const langToken = (info.split(/\s+/)[0] || '').replace(/[^\w+#.-]/g, '').slice(0, 30) || 'text';
    blocks.push({ language: langToken, code: match[3], fullMatch: match[0] });
  }
  return blocks;
}
function stripCodeBlocks(text, blocks) {
  let result = text || '';
  blocks.forEach(b => { result = result.replace(b.fullMatch, ''); });
  return result.replace(/\n\s*\n\s*\n/g, '\n\n').trim();
}
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}
function attachCopy(btn, codeText) {
  if (!btn) return;
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      let ok = false;
      if (window.electronAPI && typeof window.electronAPI.copyToClipboard === 'function') {
        ok = await window.electronAPI.copyToClipboard(codeText);
      }
      if (!ok) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(codeText);
          ok = true;
        } else {
          const ta = document.createElement('textarea');
          ta.value = codeText;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          ok = true;
        }
      }
      if (ok) {
        btn.classList.add('copied');
        const original = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(() => { btn.classList.remove('copied'); btn.textContent = original || 'Copy'; }, 1200);
      }
    } catch (err) {
      console.warn('Copy failed', err);
    }
  });
}
function addCodeSnippet(language, code, skipPersist = false) {
  if (!chatMessages) return;
  const messageDiv = document.createElement('div');
  messageDiv.className = 'message assistant';
  const timeDiv = document.createElement('div');
  timeDiv.className = 'message-time';
  timeDiv.textContent = chatTime();
  const textDiv = document.createElement('div');
  textDiv.className = 'message-text';

  const lang = (language || 'text').toLowerCase();
  const pre = document.createElement('pre');
  const codeEl = document.createElement('code');
  codeEl.className = `language-${lang}`;
  codeEl.innerHTML = escapeHtml(code || '');

  const copyBtn = document.createElement('button');
  copyBtn.className = 'copy-btn';
  copyBtn.textContent = 'Copy';
  attachCopy(copyBtn, code || '');

  pre.appendChild(copyBtn);
  pre.appendChild(codeEl);
  
  const label = document.createElement('div');
  label.style.cssText = 'font-size:var(--fs-2xs);font-weight:600;letter-spacing:.06em;color:var(--text-3);margin-bottom:6px;';
  label.textContent = `Snippet: ${lang.toUpperCase()}`;

  textDiv.appendChild(label);
  textDiv.appendChild(pre);

  messageDiv.appendChild(timeDiv);
  messageDiv.appendChild(textDiv);
  chatMessages.appendChild(messageDiv);
  chatMessages.scrollTop = chatMessages.scrollHeight;

  try { if (window.Prism && Prism.highlightElement) { Prism.highlightElement(codeEl); } } catch (_) {}

  if (!skipPersist) {
    chatHistory.push({ kind: 'snippet', language: lang, code: code || '' });
    saveHistory();
  }
}
// force: an answer with its own messageId (it replaces its streamed
// bubble, so it must never be dropped as a duplicate).
function renderAssistantResponse(response, { force = false } = {}) {
  if (!response || typeof response !== 'string') return;
  // Deduplication: avoid processing the same response twice
  const normalized = response.trim();
  const h = hashString(normalized);
  if (recentResponseHashes.has(h) && !force) return;
  recentResponseHashes.add(h);
  if (recentResponseHashes.size > RECENT_HASH_LIMIT) {
    const first = recentResponseHashes.values().next().value;
    recentResponseHashes.delete(first);
  }

  const blocks = extractCodeBlocks(response);
  const textOnly = stripCodeBlocks(response, blocks);
  // Add text response first (if any)
  if (textOnly && textOnly.trim().length) {
    addMessage(textOnly, 'assistant');
  }
  // Add each code snippet separately
  blocks.forEach(b => addCodeSnippet(b.language, b.code));
  addAnswerActions(response);
}

// Message time: 24-hour «13:50», no seconds, the same in every interface language
function chatTime() {
  return new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

// Answer metrics (src/ui/answer-metrics.js) on the actions row of the last answer
function showAnswerMetrics(timing) {
  const text = window.KnowlyMetrics ? window.KnowlyMetrics.format(timing) : '';
  if (!text || !chatMessages) return;
  let row = chatMessages.lastElementChild;
  if (!row || !row.classList.contains('answer-actions')) {
    row = document.createElement('div');
    row.className = 'answer-actions';
    chatMessages.appendChild(row);
  }
  const span = document.createElement('span');
  span.className = 'answer-metrics';
  span.textContent = text;
  span.title = window.KnowlyMetrics.tooltip();
  row.appendChild(span);
}

// "У конспект": append the whole answer (with its question) to the active knowledge base
var lastUserQuestion = "";
function addAnswerActions(fullText) {
  if (!chatMessages || !window.electronAPI || !window.electronAPI.saveToKnowledge) return;
  const question = lastUserQuestion;
  const row = document.createElement('div');
  row.className = 'answer-actions';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.innerHTML = '<i class="fas fa-thumbtack"></i> У конспект';
  btn.title = 'Додати цю відповідь у поточну базу знань (knowledge/*.md)';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const result = await window.electronAPI.saveToKnowledge({ answer: fullText, question });
      btn.innerHTML = result && result.ok
        ? `<i class="fas fa-check"></i> У «${String(result.id).replace(/[<>&"]/g, '')}»`
        : '<i class="fas fa-xmark"></i> Не вдалося';
      if (!(result && result.ok)) btn.disabled = false;
    } catch (_) {
      btn.disabled = false;
    }
  });
  row.appendChild(btn);
  chatMessages.appendChild(row);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

// Basic IPC Event Listeners - simplified

// Listen for transcription events
if (whysperAPI) {
  whysperAPI.onTranscriptionReceived((event, data) => {
    if (data && data.text) {
      handleTranscription(data.text);
    } else {
      console.warn('Invalid transcription data received:', data);
    }
  });

  whysperAPI.onInterimTranscription((event, data) => {
    if (data && data.text) {
      showInterimText(data.text);
    }
  });

  // Listen for speech status
  whysperAPI.onSpeechStatus((event, data) => {
    if (data && data.status) {
      addMessage(data.status, 'system');

      if (data.status.includes('started') || data.status.includes('Recording')) {
        handleRecordingStarted();
      } else if (data.status.includes('stopped') || data.status.includes('ended')) {
        handleRecordingStopped();
      }
    }
  });

  // Listen for speech errors
  whysperAPI.onSpeechError((event, data) => {
    if (data && data.error) {
      const reason = typeof data.error === 'string' ? data.error : '';
      addMessage(reason ? `Error in recognizing speech: ${reason}` : `Error in recognizing speech`, 'error');
      handleRecordingStopped();
    }
  });

  // Listen for other events
  whysperAPI.onRecordingStarted(() => {
    handleRecordingStarted();
  });

  whysperAPI.onRecordingStopped(() => {
    handleRecordingStopped();
  });

  whysperAPI.onSessionCleared(() => {
    addMessage('Session memory has been cleared', 'system');
  });

  // Streamed answers: a temporary bubble grows with every chunk; the
  // final answer (same messageId) replaces it with the stored message
  // and code snippets. Not persisted until it is final.
  const streams = new Map(); // messageId -> { text, div, textDiv, timer }
  const STREAM_RENDER_MS = 80;

  function nearBottom() {
    return chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight < 60;
  }

  function renderStream(entry) {
    entry.timer = null;
    if (!entry.div) {
      hideThinkingIndicator();
      entry.div = document.createElement('div');
      entry.div.className = 'message assistant streaming';
      const timeDiv = document.createElement('div');
      timeDiv.className = 'message-time';
      timeDiv.textContent = chatTime();
      entry.textDiv = document.createElement('div');
      entry.textDiv.className = 'message-text';
      entry.div.appendChild(timeDiv);
      entry.div.appendChild(entry.textDiv);
      chatMessages.appendChild(entry.div);
    }
    const stick = nearBottom();
    entry.textDiv.innerHTML = formatMarkdown(entry.text);
    if (stick) chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  function dropStream(messageId) {
    const entry = streams.get(messageId);
    if (!entry) return null;
    clearTimeout(entry.timer);
    streams.delete(messageId);
    updateStopButton();
    return entry;
  }

  // While an answer is being written: Stop instead of Send, and Esc stops it
  const stopButton = document.getElementById('stopButton');
  function updateStopButton() {
    const busy = streams.size > 0;
    if (stopButton) stopButton.hidden = !busy;
    if (sendButton) sendButton.hidden = busy;
  }
  function stopAnswer() {
    if (whysperAPI.stopAnswer) whysperAPI.stopAnswer();
  }
  if (stopButton) stopButton.addEventListener('click', stopAnswer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && streams.size > 0) { e.preventDefault(); stopAnswer(); }
  });

  if (whysperAPI.onLlmResponseStart) {
    whysperAPI.onLlmResponseStart((event, data) => {
      if (data && data.messageId) streams.set(data.messageId, { text: '', div: null, textDiv: null, timer: null });
      updateStopButton();
    });
  }

  if (whysperAPI.onLlmResponseChunk) {
    whysperAPI.onLlmResponseChunk((event, data) => {
      if (!data || !data.messageId || typeof data.delta !== 'string' || !data.delta) return;
      let entry = streams.get(data.messageId);
      if (!entry) {
        entry = { text: '', div: null, textDiv: null, timer: null };
        streams.set(data.messageId, entry);
      }
      entry.text += data.delta;
      // Re-render the Markdown at most every STREAM_RENDER_MS.
      if (!entry.timer) entry.timer = setTimeout(() => renderStream(entry), entry.div ? STREAM_RENDER_MS : 0);
    });
  }

  whysperAPI.onTranscriptionLlmResponse((event, data) => {
    if (data && data.response) {
      try { hideThinkingIndicator(); } catch (_) {}
      const entry = data.messageId ? dropStream(data.messageId) : null;
      if (entry && entry.div) entry.div.remove();
      renderAssistantResponse(data.response, { force: !!data.messageId });
      showAnswerMetrics(data.metadata && data.metadata.timing);
    }
  });

  // AI / screenshot errors: end the thinking panel and any streamed
  // bubble (its partial text stays visible) and say what went wrong.
  function showRequestError(title, data) {
    try { hideThinkingIndicator(); } catch (_) {}
    const ids = data && data.messageId ? [data.messageId] : [...streams.keys()];
    ids.forEach((id) => {
      const entry = dropStream(id);
      if (entry && entry.div) entry.div.classList.remove('streaming');
    });
    const reason = data && data.error ? String(data.error) : 'невідома помилка';
    // core/errors.js: title + what to do + a button to the settings page that fixes it
    addMessage(data && data.title ? `${title}: ${data.title}` : `${title}: ${reason}`, 'error', true);
    const last = chatMessages && chatMessages.lastElementChild;
    if (last && data && (data.hint || data.page)) {
      if (data.hint) {
        const hint = document.createElement('div');
        hint.className = 'message-hint';
        hint.textContent = data.hint;
        last.appendChild(hint);
      }
      if (data.page && whysperAPI.showSettings) {
        const btn = document.createElement('button');
        btn.className = 'message-action';
        btn.textContent = 'Відкрити налаштування';
        btn.addEventListener('click', () => whysperAPI.showSettings(data.page));
        last.appendChild(btn);
      }
      if (data.detail && data.detail !== data.title) last.title = data.detail;
    }
  }
  if (whysperAPI.onLlmError) whysperAPI.onLlmError((event, data) => showRequestError('Помилка ШІ', data));
  if (whysperAPI.onOcrError) whysperAPI.onOcrError((event, data) => showRequestError('Не вдалося зробити знімок', data));
}

// UI Event Listeners
if (clearHistoryBtn) {
  clearHistoryBtn.addEventListener('click', () => clearChatHistory());
}
const transcriptsBtn = document.getElementById('transcriptsBtn');
if (transcriptsBtn) transcriptsBtn.addEventListener('click', () => whysperAPI && whysperAPI.toggleTranscripts && whysperAPI.toggleTranscripts());

if (micButton) {
  micButton.addEventListener('click', async () => {
    if (!isInteractive) {
      addMessage('Window is in non-interactive mode. Press Alt+A to enable interaction.', 'error');
      return;
    }
    if (!speechAvailable) {
      addMessage('Speech recognition is not configured.', 'system');
      return;
    }

    try {
      if (isRecording) {
        if (whysperAPI) {
          const result = await whysperAPI.stopSpeechRecognition();
        }
      } else {
        if (whysperAPI) {
          const result = await whysperAPI.startSpeechRecognition();
        }
      }
    } catch (error) {
      addMessage("Error in recognizing speech", 'error');
    }
  });
}

if (sendButton) {
  sendButton.addEventListener('click', () => knowlySend());
}

// Auto-resize for multiline textarea
function autoGrow(el) {
  if (!el) return;
  el.style.height = 'auto';
  const max = 140; // keep within container limits
  el.style.height = Math.min(el.scrollHeight, max) + 'px';
}
if (messageInput) {
  autoGrow(messageInput);
  messageInput.addEventListener('input', () => autoGrow(messageInput));
}

// Replace keypress with keydown to support Shift+Enter for newline and Enter to send
if (messageInput) {
  messageInput.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      knowlySend();
    }
    // If Shift+Enter, allow default to insert newline
  });
}

// Global keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if (e.altKey && e.key === 'r') {
    e.preventDefault();
    if (!isInteractive || !speechAvailable) return;
    micButton && micButton.click();
  }
});

// Initialize
if (!chatHistory || chatHistory.length === 0) {
  addMessage('Recording in Progress. press Alt+R to stop recording.', 'system');
}
