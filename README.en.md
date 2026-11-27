<p align="center">
  <img src="assets/icons/app-icon-256.png" alt="KnOwly" width="128" height="128">
</p>

<h1 align="center">KnOwly</h1>

<p align="center"><a href="README.md">Українська</a> · <b>English</b></p>

**An AI assistant for studying and finding solutions fast.** Ask by voice, text or screenshot: the answer streams into the chat or into a small window on top of the screen, with code highlighting. Your own notes are plain `.md` files.

*KnOwly by Oleksandr Kyrychenko* · a fork of [OpenCluely](https://github.com/TechyCSR/OpenCluely) (Apache-2.0)

<p align="center">
  <img src="docs/screenshots/en/overlay-quick-ai.png" alt="KnOwly bar with quick settings" width="760">
</p>

> **Alpha (0.5.0-alpha).** The latest release is 0.3.0; 0.4.0 is being prepared for release, 0.5.0 is in progress. The core works, but expect bugs. Please report them in Issues.

## Contents

- [Screenshots](#screenshots)
- [What's new in 0.4–0.5 (in progress)](#whats-new-in-0405-in-progress)
- [What's new in 0.3](#whats-new-in-03)
- [Installation](#installation)
- [API keys](#api-keys)
- [KnOwly Settings](#knowly-settings)
- [Features](#features)
- [Knowledge bases](#knowledge-bases)
- [Saving tokens and tracking costs](#saving-tokens-and-tracking-costs)
- [Hotkeys](#hotkeys)
- [`.env` settings](#env-settings)
- [Privacy](#privacy)
- [Troubleshooting](#troubleshooting)
- [For developers](#for-developers)

## Screenshots

| Chat: a voice request waits for the pause | Answer on top of the screen |
|---|---|
| <img src="docs/screenshots/en/chat.png" alt="Chat" width="360"> | <img src="docs/screenshots/en/response.png" alt="Answer window" width="460"> |

| Quick settings: listening | Quick settings: requests | Transcript history |
|---|---|---|
| <img src="docs/screenshots/en/overlay-listening.png" alt="Listening" width="300"> | <img src="docs/screenshots/en/overlay-requests.png" alt="Requests" width="300"> | <img src="docs/screenshots/en/transcripts.png" alt="Transcript history" width="260"> |

The settings app is shown under [KnOwly Settings](#knowly-settings). Screenshots use demo data.

## What's new in 0.4–0.5 (in progress)

- **Electron 45** instead of 29 (current security updates): the bar appears in about 0.36 s instead of 0.61 s. The 32-bit Windows build is gone.
- **Stop an AI answer:** a Stop button in the chat and the answer window, `Esc`, or `Ctrl+Shift+X`. The connection closes at once, so the rest of the answer is not billed; the part already written stays, marked "Stopped".
- **KnOwly Settings in the installer:** `Ctrl+,` in the installed app opens the full settings app (the same exe in its own window), not the old small window.
- **Notes in the installed app** live in `%APPDATA%\Knowly\knowledge` and can be edited freely.
- **First start without a key** opens KnOwly Settings → Connections once.
- **Real provider logos** (Gemini, Claude, OpenAI, OpenRouter, DeepSeek, Groq, Ollama, LM Studio, Azure, Soniox, ElevenLabs, Speechmatics) in the settings, lists and bar chips; visible in dark and light themes.
- **Voice requests wait for a real pause:** long, fast speech is no longer split into several requests.
- **Cost under every answer** ("≈ $0,0012 (3,1K → 420)") and a **spending limit** per day / month: the AI chip turns orange at 80% and red over the limit. Warning only; requests are never blocked.
- **Speech vocabulary from your notes:** terms of the selected knowledge base (headings, bold text, code, acronyms such as SQL or PostgreSQL) tell the recognizer how to spell them. The switch and the term list are in KnOwly Settings → Listening.
- **Better term recognition:** acronyms (SQL, NoSQL, C++, API…) are sent to the recognizer with how they sound, and the AI repairs "noisy" words by sound and writes one line "Understood as: …" instead of reasoning aloud.
- **Cloud speech model choice** (for example Speechmatics Enhanced / Standard / Melia) in quick settings.

## What's new in 0.3

- **A new macOS-inspired design** for the bar, chat, answer window and KnOwly Settings: dark, light or system theme, 7 accent colours, window material (KnOwly's own glass; Acrylic or Mica for KnOwly Settings on Windows 11), corner radius, density, code theme, reduced motion.
- **Interface language:** Ukrainian, English or Russian (KnOwly Settings → Appearance).
- **Answer language:** Ukrainian, English, or "same as the question" (KnOwly Settings → Answers). The AI's internal instructions are in English because that takes fewer tokens; the answer still comes in the chosen language.
- **Smart voice filter:** only questions and requests reach the AI; "uh-huh", "got it" and small talk are skipped. The AI knows transcripts are often garbled and reconstructs what was meant.
- **Transcript history:** everything speech recognition heard and what happened to it (answered / skipped and why). Put any line into the chat or ask the AI again, or ask your own question.
- **Costs:** tokens, minutes of speech recognition and the approximate cost per model for a day, a week or a month.
- **Cloud speech recognition:** Soniox, ElevenLabs, Speechmatics, Azure or local Whisper; pick the model right in quick settings.
- **Answer metrics:** time to the first word, the model's thinking time and the total time under every answer.
- **Idle fade:** the bar becomes more transparent when unused and comes back on hover.
- **Answers in the chat by default**; the separate on-screen answer window is optional.

Full list of changes: [CHANGELOG.md](CHANGELOG.md) (in Ukrainian).

## Installation

### Option 1. Installer

Requires 64-bit Windows 10 or 11.

1. Download `KnOwly-Setup-<version>.exe` from **Releases** and run it.
2. Windows may show "Windows protected your PC" (the app is not signed yet): **More info → Run anyway**.
3. Start KnOwly from the shortcut. On the first start without a key, KnOwly Settings → Connections opens: paste an AI key; see [API keys](#api-keys). Later `Ctrl+,` opens the settings.

### Option 2. From source

1. Install **Node.js LTS** from https://nodejs.org.
2. Get the code (**Code → Download ZIP**) or `git clone <repository URL> knowly`.
3. Double-click **`start-knowly.bat`**. The first start installs the dependencies (1–3 min); after that the app starts in seconds. **`start-knowly-settings.bat`** opens KnOwly Settings.

From a terminal (Windows, macOS, Linux):
```bash
npm install
npm start            # KnOwly
npm run settings     # KnOwly Settings
```

> Don't close the black console window: it closes the app too.

**Speed tip.** Don't keep the code folder in OneDrive: thousands of `node_modules` files get synced and scanned by the antivirus, and start-up takes 5–30 s instead of a second. Put it somewhere like `C:\dev\knowly`. Adding the folder to Microsoft Defender exclusions makes it faster still (only for code you trust): `Add-MpPreference -ExclusionPath "C:\dev\knowly"` in an administrator PowerShell.

### Local Whisper (optional)

Free offline recognition needs Python 3.10+:
```bash
python -m venv .venv-whisper
.venv-whisper\Scripts\pip install openai-whisper      # Linux/macOS: .venv-whisper/bin/pip
```
or run `./setup.sh` in Git Bash. Download the model with the button in KnOwly Settings → Listening. Cloud services (Soniox, ElevenLabs, Speechmatics, Azure) need nothing installed, only a key.

## API keys

You need a key for at least one AI service:

| Service | Where to get it |
|---|---|
| Google Gemini (has a free tier) | https://aistudio.google.com/apikey |
| Anthropic Claude | https://console.anthropic.com/settings/keys |
| OpenAI-compatible: OpenAI, OpenRouter, DeepSeek, Groq, Ollama, LM Studio | on the service's site (Ollama and LM Studio need no key) |

Enter keys in **KnOwly Settings → Connections** (the Test button makes a real request) or in the bar's quick settings. They are stored **only** in the `.env` file:

| How it runs | Where `.env` is |
|---|---|
| From source | in the project folder (if missing, `%APPDATA%\Knowly\.env`) |
| Installed app | `%APPDATA%\Knowly\.env` |

`.env` never goes into git or the installer; before every release `npm run check:secrets` (and GitHub Actions) checks that no key is in the repository or the build. If a key leaks, create a new one right away and delete the old one.

## KnOwly Settings

A separate settings app: `Ctrl+,` or the "All settings" button in KnOwly (from source and in the installer), or `start-knowly-settings.bat` / `npm run settings`. It runs alongside KnOwly. It writes the same files as KnOwly: keys in `.env`, the rest in `knowly-settings.json`. A running KnOwly picks up changes at once.

| Page | What's there |
|---|---|
| <img src="docs/screenshots/en/settings-connections.png" alt="Connections" width="420"> | **Connections.** Keys for Gemini, Claude, OpenAI-compatible services and cloud speech, with a test button. |
| <img src="docs/screenshots/en/settings-model.png" alt="AI models" width="420"> | **AI models.** The active provider and a live model list with speed checks. Models marked ★ appear in quick settings. |
| <img src="docs/screenshots/en/settings-answers.png" alt="Answers" width="420"> | **Answers.** Answer language, style (normal / brief / simple / exam / full), level, self-check mode, length, specialization, programming language and token saving. |
| <img src="docs/screenshots/en/settings-speech.png" alt="Listening" width="420"> | **Listening.** Microphone, PC sound or both (optionally one app: Zoom, Teams, a browser). Recognition engine and model, languages; for Whisper, GPU or CPU and model download. |
| <img src="docs/screenshots/en/settings-requests.png" alt="Voice & screenshots" width="420"> | **Voice & screenshots.** Send at once or into the chat box, pause after a phrase, the "questions only" filter, where answers appear (chat, on-screen window, both), screenshots on the AI's request. |
| <img src="docs/screenshots/en/settings-knowledge.png" alt="Knowledge bases" width="420"> | **Knowledge bases.** The built-in "No notes" option, creating, an editor, importing `.md` / `.txt` (button or drag and drop), quick notes. |
| <img src="docs/screenshots/en/settings-usage.png" alt="Costs" width="420"> | **Costs.** Requests, tokens, speech minutes and the approximate cost per model; prices can be corrected. |
| <img src="docs/screenshots/en/settings-appearance.png" alt="Appearance" width="420"> | **Appearance.** Interface language, theme, accent, material, transparency, corner radius, density, code theme, text size, idle fade, ghost mode (windows hidden from screen recording). |
| <img src="docs/screenshots/en/settings-bar.png" alt="Bar" width="420"> | **Bar.** Order and visibility of the bar buttons (drag and drop). |
| <img src="docs/screenshots/en/settings-shortcuts.png" alt="Hotkeys" width="420"> | **Hotkeys.** Change, disable or reset any combination; KnOwly warns about conflicts with Windows and other apps. |

## Features

- **Voice, text or screenshot.** Screenshots go to the AI as images, no OCR. Attach several screenshots to one question; `Ctrl+V` in the chat pastes an image.
- **Two audio sources (Windows).** The microphone ("User") and PC sound ("Other person": a call, a lecture, a video) are recognised separately, so the AI sees who said what. You can listen to a single app.
- **Voice requests sent at once or into the chat box**, with an adjustable pause (0.3–6 s) and a countdown above the input.
- **Vocabulary from your notes:** terms of the selected knowledge base go to the recognizer first, so a spoken "S-Q-L" becomes SQL, not "heap".
- **The AI decides whether it needs a screenshot:** a short planning request checks whether the question is about the screen ("what's wrong here?"). KnOwly's own windows never appear in the capture.
- **Several AI providers:** Gemini, Claude (Haiku, Sonnet, Opus, Fable), any OpenAI-compatible API. Each keeps its own key.
- **Quick settings on the bar** (`Ctrl+Shift+K`): provider and model, key, connection test, what to listen to, speech engine and model, where answers go, transparency.
- **Ghost mode:** KnOwly's windows are protected from screen capture (invisible in screen sharing and recordings).
- **Stop an answer:** the Stop button, `Esc` or `Ctrl+Shift+X`; the part already written stays.
- **Conversation memory** for follow-up questions, and a **"To notes"** button under each answer.
- **Code highlighting** for any language, and formulas.

## Knowledge bases

Each file in the notes folder is a separate base. The file name is the name in the list (`History.md` → "History"). Folder: `knowledge/` in the project (from source) or `%APPDATA%\Knowly\knowledge` (installed app). The easiest way to manage them is KnOwly Settings → Knowledge bases.

- **"No notes"** is built in: a plain AI request with no extra context.
- **The base is added to every request** (voice, chat, screenshot). Large notes with `#` / `##` / `###` sections are sent in parts: only the sections the question needs.
- Sections titled "System prompt", "Instructions", "Rules", "How to use", or marked `[always]` in the heading, are always included.
- New files and edits apply at once, no restart.
- Notes are personal: the `knowledge/` folder is not in git.
- **The programming language** (C++, C, Python, Java, JavaScript or None) is set separately; changing it mid-conversation stops the model from writing in the old one.

## Saving tokens and tracking costs

A voice or chat question makes two requests: a short **plan** (is a screenshot needed, which note sections to add) and the **answer** with only what's needed. The plan adds about 0.5–2 s.

| Setting (KnOwly Settings → Answers) | What it does |
|---|---|
| **AI pick** (default) | The model picks the note sections in the planning request |
| **Smart pick** | Sections are picked locally by the question's words, no extra request |
| **Whole notes** | Most accurate; repeats are cheaper thanks to caching |
| **Conversation memory** | How many earlier messages go with a request (0–30) |
| **Compress old answers** | Long old answers in the history are shortened |
| **Prompt cache (Claude)** | A repeated request prefix costs about 10% of the price |

All internal AI instructions are in English, which takes fewer tokens. **KnOwly Settings → Costs** shows what was actually used: requests and tokens per model, cloud speech minutes and the approximate cost. Prices are built in (Claude, Gemini, common OpenAI-compatible models, Soniox, ElevenLabs, Speechmatics, Azure) and can be edited; local models are free. Statistics stay on this computer (`usage.json` next to `.env`).

Every answer shows its approximate cost (plan + answer) and tokens: input → output. Tokens of a stopped answer are estimated from the text length. The **spending limit** per day and month is set on the same Costs page: at 80% the AI chip on the bar turns orange, over the limit it turns red, and KnOwly tells you once. Requests are never blocked.

## Hotkeys

The full list is behind the **ℹ** button on the bar. Change any of them in KnOwly Settings → Hotkeys; defaults:

| Keys | Action |
|---|---|
| `Ctrl+Shift+S` | Screenshot (straight to the AI or into the chat) |
| `Ctrl+Alt+S` | Screenshot into the chat box |
| `Alt+R` | Start / stop listening |
| `Ctrl+Shift+Enter` | Send the voice request now, without waiting for the pause |
| `Ctrl+Shift+M` | Voice: straight to the AI ⇄ into the chat box |
| `Ctrl+Shift+X` | Stop the AI answer (also `Esc` in a KnOwly window) |
| `Ctrl+Shift+Y` | Copy the last answer |
| `Ctrl+Shift+C` | Chat |
| `Ctrl+Shift+K` | Quick settings |
| `Ctrl+,` | All settings |
| `Ctrl+Shift+V` | Hide KnOwly completely / bring it back |
| `Alt+A` | Click-through (on / off) |
| `Ctrl+Alt+↑/↓` | Less / more transparent |
| `Ctrl+↑/↓` | Previous / next knowledge base |
| `Ctrl+←/→` | Move the windows (in click-through mode) |
| `Ctrl+Shift+\` | Clear the conversation |
| — | Transcript history, next answer style, save the answer to notes, windows always on top (assign your own) |

## `.env` settings

You rarely need to edit it by hand: everything is in KnOwly Settings. Main variables (full list in `env.example`):

| Variable | Purpose |
|---|---|
| `LLM_PROVIDER` | `gemini` (default), `anthropic` or `openai` |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini key and model |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Claude key and model (default `claude-haiku-5-5`) |
| `OPENAI_BASE_URL`, `OPENAI_MODEL`, `OPENAI_API_KEY`… | An OpenAI-compatible service; separate keys `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY` |
| `ANSWER_LANGUAGE` | Answer language: `en` (default), `uk` or `auto` |
| `SPEECH_PROVIDER` | `whisper`, `soniox`, `elevenlabs`, `speechmatics` or `azure` |
| `SPEECH_LANGUAGES` | Languages for cloud recognition (default `en,uk,ru`) |
| `USAGE_LIMIT_DAY`, `USAGE_LIMIT_MONTH` | Spending limit in USD (warning only; empty = no limit) |
| `SPEECH_VOCAB`, `SPEECH_VOCAB_FROM_NOTES` | Your own terms, comma separated; vocabulary from the selected notes (`true` by default) |
| `WHISPER_LANGUAGE`, `WHISPER_MODEL`, `WHISPER_DEVICE` | Whisper language (`en`), model (`auto`: `turbo` with NVIDIA, `small` without) and device |
| `WHISPER_RESPONSE_TARGET` | Where answers appear: `chat` (default), `overlay` or `both` |
| `VOICE_SEND_MODE`, `VOICE_PAUSE_MS` | Voice requests: `auto` / `input`, and the pause in ms |
| `VOICE_ONLY_QUESTIONS` | `false` sends everything to the AI, not only questions |
| `SYSTEM_AUDIO_MODE`, `SYSTEM_AUDIO_APP` | What to listen to (`mic`, `system`, `both`) and a single app |
| `KNOWLEDGE_MODE` | `ai` (default), `smart` or `full` |
| `CONTEXT_HISTORY`, `HISTORY_TRIM`, `PROMPT_CACHE` | Conversation memory, history compression, Claude cache |

Appearance, interface language, hotkeys and the button order are stored in `knowly-settings.json`.

## Privacy

- **Network:** only the chosen AI provider and, if chosen, the speech service. No telemetry or analytics.
- **Screenshots and audio** go to the chosen services for processing; local Whisper works offline. Temporary audio files are deleted right away.
- **Stored locally:** logs (`~/.KnOwly/logs`, 14–30 days), cost statistics (`usage.json`), notes (`knowledge/` or `%APPDATA%\Knowly\knowledge`).
- **Window protection:** AI answers go through an HTML sanitizer; every window has a Content-Security-Policy and runs sandboxed; the main process accepts commands only from KnOwly's own pages. TLS is verified for every service.
- **When recording a call**, tell the other person: many countries require it by law.

## Troubleshooting

| Problem | What to do |
|---|---|
| `Node.js not found` | Install Node.js LTS and restart the computer (to refresh PATH) |
| A console but no window | Wait 5–10 s on the first start. Otherwise delete `node_modules` and run the `.bat` again |
| The windows "disappeared" | `Ctrl+Shift+V` brings hidden windows back |
| "Invalid key" / 401 / 403 | Check the key with Test in KnOwly Settings → Connections |
| Azure: 401 | The region doesn't match the resource: use **Location** from the Azure Portal (e.g. `westeurope`) |
| Whisper doesn't recognise | Needs Python 3.10+ and `.venv-whisper` (see [Local Whisper](#local-whisper-optional)) |
| Whisper slow with NVIDIA | KnOwly Settings → Listening shows whether the GPU is used. If "no CUDA": `.venv-whisper\Scripts\python -m pip install torch --index-url https://download.pytorch.org/whl/cu126` |
| An answer is too long or off-topic | `Esc` in a KnOwly window or `Ctrl+Shift+X` stops it |
| The installed app doesn't see the key | The key must be in `%APPDATA%\Knowly\.env` |

Logs: `%USERPROFILE%\.KnOwly\logs`. When adding log lines to a bug report, make sure they contain no keys.

## For developers

```bash
npm start                  # KnOwly
npm run settings           # KnOwly Settings
npm test                   # unit tests (node:test; the HTML sanitizer runs in a hidden Electron window)
npm run check:secrets      # no keys in git
npm run build:win          # Windows installer (secret checks before and after)
```

**Releases.** A `vX.Y.Z` tag (with a hyphen = pre-release) runs GitHub Actions: Windows and Linux builds, secret checks, the release.

**Layout.**
```
src/main/        boot.js (entry: KnOwly, or KnOwly Settings with --knowly-settings), main process: app-controller.js (start-up, hotkeys), answers.js (AI, screenshots),
                 voice.js (voice, transcript history), quick-settings.js, preferences.js, ipc.js
src/core/        shared logic: config, .env, knowledge bases, prompts, language, look, usage and prices
src/services/    AI providers (llm/: requests, planning, transport, diagnostics), speech recognition
                 (speech/: streams, Whisper; stt/: Soniox, ElevenLabs, Speechmatics, Azure)
src/i18n/        interface dictionaries (Ukrainian → English, Russian)
src/styles/      design tokens (tokens.css) and shared components
src/ui/, windows/  window scripts and pages
settings-app/    the separate KnOwly Settings app
knowledge/       knowledge bases (*.md, not in git)
test/            unit tests (*.test.js) and test notes (fixtures/)
```

README screenshots: `KNOWLY_CAPTURE=<dir>` (KnOwly) and `KNOWLY_SETTINGS_CAPTURE=<dir>` (KnOwly Settings) with `KNOWLY_CAPTURE_LOOK='{"uiLanguage":"en"}'`.

## Changes from OpenCluely

KnOwly is a fork of [OpenCluely](https://github.com/TechyCSR/OpenCluely) by TechyCSR. The main differences:

- A separate **KnOwly Settings** app with live reload, a new token-based design, three interface languages.
- **File-based knowledge bases** instead of skills hardcoded in the code; smart section picking.
- **Several AI providers** and **five speech engines**; PC sound as a second source, labelled by speaker.
- **Fixed:** system slowdowns (OpenCluely captured the whole screen every 5 s), disabled TLS verification for Gemini, XSS in answers, Azure on Windows, `npm start` on Windows, slow fallback to a backup model.
- The code is split into modules; about 3,000 lines of dead code and the OpenCluely landing site were removed.

Ideas for the next versions: [ROADMAP.md](ROADMAP.md).

## License

[Apache License 2.0](LICENSE). See also [NOTICE](NOTICE).
