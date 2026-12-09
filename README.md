# Agentic OS

An **agent-native desktop operating system layer for Linux**: a full windowed desktop (window manager, dock, panel,
launcher, notifications, lock screen, 18 apps) driven by a local AI "brain" that can *see and operate* the machine
in real time — by text or by voice — with human approval for anything risky.

It runs on top of your existing Linux install (real files, real processes, real terminal, real Wi-Fi/audio/brightness).
Local-first: Ollama models, local speech-to-text and text-to-speech, SQLite + Chroma memory. No cloud required.

```
Browser / Tauri shell (Next.js)  <──WebSocket events + REST──>  Brain (FastAPI)
  window manager · 18 apps                                       ├─ Instant intent engine   (ms, no model)
  dock · panel · launcher · palette                              ├─ Fast loop (LLM + tools) / Deep loop (LangGraph)
  notifications · lock · Pulse HUD                               ├─ SafetyGate (3 tiers, approvals, audit)
                                                                 ├─ OS services  (/api/os/*, /ws/os/*)
                                                                 ├─ Voice (wake word → VAD → STT → TTS, barge-in)
                                                                 └─ MCP tool servers (os, gui, browser, android…)
```

## What makes it different

### ⚡ Instant lane — commands in milliseconds, not seconds
Most spoken/typed commands never touch an LLM. A rule-based **intent engine** runs *before* memory recall, history
loading and any model call:

| You say | Result | Latency |
|---|---|---|
| "open browser" · "open files and then the terminal and settings" | windows open | ~1 ms |
| "go to youtube dot com" · "open github" · "open this website" (clipboard) | site opens in the Browser app | ~1 ms |
| "search for linux tutorials" · "search youtube for lofi" | search results page | ~1 ms |
| "scroll down" · "scroll to the bottom" · "go back" · "refresh" · "click link two" | acts on the focused window / browser | ~1 ms |
| "set volume to 30" · "mute" · "brightness up" | real PulseAudio / backlight change | ~50 ms |
| "take a note buy milk" · "remind me to stretch in 30 minutes" | note / task + reminder | ~5 ms |
| "how's my system" · "what's using the CPU" · "brief me" | live answer | ~150 ms |

Anything it doesn't fully understand falls through to the LLM (Fast loop) and finally the multi-step Deep loop.
Compound commands are validated **before** anything executes — never half-done.
More speed: speech starts after the *first sentence* is synthesized (sentence-pipelined TTS), an audible "One moment."
when a reply takes >1.4 s, models warmed at boot, memory recall capped at 0.9 s and run in parallel with history,
OS-vocabulary bias for Whisper. Every reply shows its measured latency (⚡ 12 ms · instant).

Verify the whole voice path any time (real VAD + Whisper + intents, safe side-effect stubs):

```bash
.venv/bin/python scripts/voice_selftest.py --voices 2
```

### 🫀 Pulse — an OS that watches itself
Pulse turns telemetry into **actionable suggestions** with one-click fixes: CPU hogs, memory pressure, disk nearly
full, low battery, failed services, imminent events. Each card carries buttons (*Investigate with agent*, *Open
Monitor*, *Power saver*, *Snooze 1h*). Pulse only suggests — anything risky still goes through the agent and the
SafetyGate. Configure categories in **Settings → Agent & Voice**.

### 👁 Live agent presence
When the agent acts you *see* it: a ghost cursor flies to the window it opens, and a HUD narrates each step.
**Context Lens** (`Alt+Space`) lets you ask about whatever window you're looking at — the agent receives the app,
file path and your text selection.

### 🎨 Everything is customizable
Icon style/shape/size/glyph per app (emoji, Lucide, or your own image), dock position/size/magnification/auto-hide,
panel layout and clock, window button style and radius, theme editor, fonts, wallpapers, accessibility, rebindable
shortcuts, startup apps, default apps, notification rules, export/import of all settings.
See **Settings → Personalization**.

## Apps

Agent · Agent Tasks · Agent Studio (audit, approvals, tools, skills, memory) · Files · Terminal (real PTY) ·
Code Editor (CodeMirror 6) · System Monitor · Browser · Media Player · Images · Camera · Notes · Tasks · Calendar ·
Clock · Calculator · Software (apt/flatpak/snap, approval-gated) · Settings

## Desktop features

Drag / 8-way resize / snap windows, workspaces, overview, Alt-Tab, dock with running indicators, launcher with host
apps, command palette (`Ctrl+K`: apps, files, notes, tasks, processes, memory, skills, "ask the agent"), notification
centre + calendar, quick settings (Wi-Fi, Bluetooth, volume, brightness, power profile), lock screen with PIN, idle
lock, session restore, crash-isolated apps.

| Shortcut | Action |
|---|---|
| `Ctrl+K` / `Super+Space` | Command palette / ask the agent (`?` prefix) |
| `Super+Tab` | Activities / launcher |
| `Ctrl+Alt+T` | Terminal |
| `Ctrl+Alt+←/→`, `Ctrl+Alt+1-4` | Workspaces |
| `Super+←/→/↑/↓` | Snap / maximize / restore |
| `Alt+Tab`, `Alt+F4` | Cycle / close window |
| `Super+L` · `Super+D` | Lock · show desktop |
| `Alt+Space` | Ask about this window (Context Lens) |
| `Ctrl+Alt+Esc` | **Panic**: halt all agent tasks, mic off |

All shortcuts are rebindable in Settings. (Browsers reserve some combos, e.g. `Alt+Tab`; the Tauri shell captures them.)

## Safety model

Every tool call passes the **SafetyGate**: Tier 0 (read-only) auto, Tier 1 (reversible, audited) auto, Tier 2
(destructive / external / privileged) requires approval — by click or by voice ("approve"). External data is wrapped
as `<untrusted_data>`. The file API is confined to your home/workspace/tmp with symlink-escape checks (`~/.ssh` and
`~/.gnupg` blocked). Power actions and package installs never execute directly: they create a Tier-2 approval first.
PIN uses PBKDF2 with rate limiting. WebSockets and REST require `OPENAGENT_TOKEN`.

## Quick start

```bash
cd ~/Downloads/Agentic-os
./scripts/bootstrap_linux.sh        # one-time: system deps, Ollama + models
./scripts/dev_up.sh                 # brain (:8420) + desktop (http://127.0.0.1:3420)
```

Run the brain on another port: `OPENAGENT_PORT=8421 .venv/bin/python -m brain.main`, then point the UI at it with
`NEXT_PUBLIC_BRAIN_URL` (or Settings → Agent → Brain URL).

### Better voice quality
Without voice models the system falls back to `espeak-ng` (instant but robotic). For natural speech drop
`kokoro-v1.0.onnx` + `voices-v1.0.bin` (Kokoro-82M) or a Piper voice `.onnx` into `data/models/`. Whisper size is set in
`config/models.yaml` (`tiny.en` ≈ 0.3 s, `base.en` ≈ 0.65 s per 3 s utterance on this class of CPU).

## API surface

REST `/api/os/*`, WebSockets `/ws/os/stream` (1 Hz live telemetry) and `/ws/os/pty` (terminal), plus the existing
`/api/*` and `/ws`. Full contract: [`docs/OS_API.md`](docs/OS_API.md). Agents can drive the shell through the
`os_shell_mcp` tools (open apps, notify, notes/tasks/events, volume, processes with approval…).

## Tests

```bash
.venv/bin/python -m pytest tests/unit            # OS services, intents, safety, Pulse
.venv/bin/python -m pytest tests/integration     # MCP, voice (needs audio stack), browser, android bridge
.venv/bin/python scripts/voice_selftest.py       # spoken commands end to end
cd desktop_client && npx tsc --noEmit
```

Known: `test_wav_wakeword_to_stt_fastloop_tts_and_barge_in` is timing/hardware dependent and flaky.

## Android companion & remote access

Kotlin companion app, mDNS discovery, WireGuard for remote access: see `android_client/` and
`scripts/build_android_apk.sh`.

## Roadmap

SSO/OIDC identities, per-app sandboxing of agent-driven GUI actions, bundled Kokoro voice, scrollback search in
Terminal, find-in-files in Editor, multi-user profiles.
