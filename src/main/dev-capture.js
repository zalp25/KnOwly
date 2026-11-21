/**
 * Dev aid: KNOWLY_CAPTURE=<dir> renders the README screenshots of the main
 * windows with demo content, saves them as transparent PNGs and quits.
 *
 *   KNOWLY_CAPTURE=shots LLM_PROVIDER=anthropic SPEECH_PROVIDER=whisper npm start
 *
 * Nothing is sent to an AI and nothing is saved: the demo question and answers
 * are pushed straight into the windows. The pictures are the raw windows; put
 * them on a background afterwards if needed.
 */
const fs = require('fs');
const path = require('path');

const QUESTION = 'Чим відрізняється стек від черги? Коротко і з прикладом';
const ANSWER = [
  '**Стек** — LIFO: останнім поклав, першим взяв (як стопка тарілок).',
  '',
  '**Черга** — FIFO: першим прийшов, першим обслужили (як черга в касу).',
  '',
  '- Стек: `push` / `pop` з верху',
  '- Черга: `enqueue` з кінця, `dequeue` з початку',
  '- У Python: стек — `list`, черга — `collections.deque`',
  '',
  '**Запам\'ятай:** стек — «скасувати дію», черга — «обробка по порядку».'
].join('\n');
const PENDING = 'а де використовується двостороння черга';
const CODE_ANSWER = [
  '## Бінарний пошук',
  '',
  'Ділить **відсортований** масив навпіл на кожному кроці й відкидає половину, де відповіді точно немає.',
  '',
  '- Час: `O(log n)`',
  '- Пам\'ять: `O(1)`',
  '- Умова: масив відсортований',
  '',
  '```python',
  'def binary_search(a, x):',
  '    lo, hi = 0, len(a) - 1',
  '    while lo <= hi:',
  '        mid = (lo + hi) // 2',
  '        if a[mid] == x:',
  '            return mid',
  '        if a[mid] < x:',
  '            lo = mid + 1',
  '        else:',
  '            hi = mid - 1',
  '    return -1',
  '```'
].join('\n');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runCapture({ windowManager, logger, dir, ctrl }) {
  const log = (msg) => process.stderr.write(`[capture] ${msg}\n`);
  const watchdog = setTimeout(() => { log('timeout, quitting'); process.exit(1); }, 90000);
  const main = windowManager.getWindow('main');
  const chat = windowManager.getWindow('chat');
  const answer = windowManager.getWindow('llmResponse');
  const js = (win, code) => win.webContents.executeJavaScript(code);
  const screenShot = async (win, name) => {
    const { desktopCapturer, screen } = require('electron');
    const b = win.getBounds();
    const display = screen.getDisplayMatching(b);
    const k = display.scaleFactor;
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: display.size.width * k, height: display.size.height * k } });
    const source = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    const pad = 24;
    const crop = {
      x: Math.max(0, Math.round((b.x - display.bounds.x - pad) * k)),
      y: Math.max(0, Math.round((b.y - display.bounds.y - pad) * k)),
      width: Math.round((b.width + pad * 2) * k),
      height: Math.round((b.height + pad * 2) * k)
    };
    fs.writeFileSync(path.join(dir, `${name}.png`), source.thumbnail.crop(crop).toPNG());
    log(`saved ${name}`);
  };
  const shot = async (win, name) => {
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `${name}.png`), image.toPNG());
    log(`saved ${name}`);
  };

  try {
    fs.mkdirSync(dir, { recursive: true });
    windowManager.setInteractive(true);
    await wait(3500); // quick state, model list and worker status settle

    // Default look whatever the user picked, on screen only.
    // KNOWLY_CAPTURE_LOOK='{"theme":"light"}' captures another look (design review).
    const { normalizeAppearance } = require('../core/appearance');
    let extra = {};
    try { extra = JSON.parse(process.env.KNOWLY_CAPTURE_LOOK || '{}'); } catch (_) { /* ignore */ }
    const look = JSON.stringify({ ...normalizeAppearance(extra), nativeActive: !!windowManager.backdrop });
    for (const win of [main, chat, answer]) {
      await js(win, `window.knowlyGlass && window.knowlyGlass.applyAppearance(${look})`);
    }
    // The chat restores the saved conversation; show only the demo (the saved one is untouched)
    await js(chat, "document.getElementById('chatMessages').innerHTML = ''");

    // Neutral demo knowledge base on the bar (display only, not selected)
    await js(main, `(() => { const s = document.getElementById('skillSelect');
      if (s && [...s.options].some((o) => o.value === 'DSA')) s.value = 'DSA'; })()`);

    const quick = async (tab, name) => {
      await js(main, `(() => { const pop = document.getElementById('quickPopover') || document.querySelector('.qs-popover');
        if (!pop || !pop.classList.contains('is-open')) document.getElementById('quickButton').click();
        document.querySelector('.qs-tab[data-tab="${tab}"]').click(); })()`);
      await wait(700);
      await shot(main, name);
    };
    await quick('ai', 'overlay-quick-ai');
    await quick('requests', 'overlay-requests');

    windowManager.broadcastToAllWindows('recording-started', {});
    await wait(300);
    await quick('listen', 'overlay-listening');
    windowManager.broadcastToAllWindows('recording-stopped', {});

    await js(main, `(() => { document.getElementById('quickButton').click(); })()`);
    await wait(400);
    // A click loads the hotkey list from the main process and opens the popover
    await js(main, "document.getElementById('infoButton').click()");
    await wait(1800); // the hotkey list arrives asynchronously and re-renders
    // A combination another program on this PC holds is not part of the demo
    await js(main, `(() => {
      document.querySelectorAll('#shortcutsBody .kbd.taken').forEach((k) => k.classList.remove('taken'));
      document.querySelectorAll('#shortcutsBody td span[style]').forEach((s) => s.remove());
      document.getElementById('shortcutsNote').style.visibility = 'hidden'; })()`);
    await wait(400); // let the window repaint before the capture
    await shot(main, 'overlay-shortcuts');
    await js(main, "document.getElementById('infoButton').click()");

    windowManager.showChatWindow();
    await js(chat, "document.getElementById('chatMessages').innerHTML = ''");
    chat.webContents.send('transcription-received', { text: QUESTION });
    await wait(300);
    chat.webContents.send('transcription-llm-response', { response: ANSWER, isTranscriptionResponse: true, metadata: { timing: { planMs: 280, firstTokenMs: 840, totalMs: 2710 } } });
    await wait(300);
    await js(chat, "document.querySelectorAll('#thinking-indicator').forEach((n) => n.remove())");
    chat.webContents.send('voice-pending', { text: PENDING, pauseMs: 1200, mode: 'input' });
    await wait(900);
    await shot(chat, 'chat');

    windowManager.showLLMResponse(CODE_ANSWER, { skill: 'DSA', processingTime: 840, timing: { planMs: 310, firstTokenMs: 920, thinkingMs: 640, totalMs: 3410 } });
    await wait(1200);
    answer.setSize(820, 440); // fit the demo answer instead of the full-height window
    await wait(500);
    await shot(answer, 'response');

    // Transcript history with demo lines (nothing is sent anywhere)
    if (ctrl && ctrl.logTranscript) {
      const demo = [['system', 'Що таке стек і де він використовується?', 'answered', ''], ['mic', 'Ага, зрозумів.', 'skipped', 'filler'],
        ['system', 'Добре, тоді переходимо до наступної теми.', 'skipped', 'model: skip'], ['mic', 'А чим черга відрізняється від стеку?', 'answered', '']];
      for (const [source, text, status, reason] of demo) {
        ctrl.logTranscript(source, text);
        ctrl._dispatchIds = ctrl._pendingTranscriptIds; ctrl._pendingTranscriptIds = [];
        ctrl.noteVoiceOutcome(status, reason);
      }
      await windowManager.toggleTranscripts(true);
      await wait(1500);
      const tw = windowManager.getWindow('transcripts');
      if (tw) await shot(tw, 'transcripts');
    }

    // capturePage() sees only the page: with a Windows backdrop also grab
    // the real screen under the focused window (design review of materials).
    if (windowManager.backdrop) {
      for (const [win, name] of [[chat, 'chat-screen'], [answer, 'response-screen']]) {
        win.show();
        win.focus();
        await wait(1200);
        await screenShot(win, name);
      }
    }
  } catch (error) {
    log(`failed: ${error.message}`);
    if (logger) logger.error('Capture failed', { error: error.message });
  }
  clearTimeout(watchdog);
  process.exit(0); // dev-only path: skip shutdown hooks that could hang
}

module.exports = { runCapture };
