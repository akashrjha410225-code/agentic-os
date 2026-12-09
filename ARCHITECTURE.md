# OpenAgentOS Architecture Blueprint

> **One Brain, Multiple Bodies** — A 100% open-source, local-first, zero-cost real-time Agentic Operating System spanning a Linux primary hub and an Android mobile companion.

---

## 1. System Topology

```mermaid
flowchart TB
    subgraph Bodies["Client Bodies (UI & Sensors)"]
        DC["Linux Desktop Client<br/>(Tauri v2 + Next.js + Tailwind + Framer Motion)"]
        AC["Android Companion App<br/>(Kotlin + Jetpack Compose + AccessibilityService)"]
    end

    subgraph Brain["Central Brain Daemon (brain/ — FastAPI + asyncio)"]
        WS["Authenticated WebSocket Hub + REST API<br/>(OPENAGENT_TOKEN + mDNS zeroconf)"]
        VOICE["Real-Time Voice Pipeline<br/>(openWakeWord -> Silero VAD -> faster-whisper -> Kokoro/Piper)"]
        FAST["Fast Loop (<1s)<br/>Intent Router & Direct Tool Dispatch"]
        DEEP["Deep Loop (LangGraph)<br/>Multi-step Planner, Reflection & Skill Synthesis"]
        GATE["3-Tier Safety Gate & Audit Logger<br/>(Tier 0/1/2 + <untrusted_data> Guard)"]
        MEM["Memory Engine<br/>(SQLite + ChromaDB + Mem0 + nomic-embed-text)"]
        ROUTER["ModelRouter<br/>(Ollama Local / OpenAI-Compatible Hook)"]
        SCHED["Scheduler & Watchers<br/>(APScheduler + watchdog inotify)"]
        MCPH["MCP Host<br/>(Dynamic Stdio/SSE Client Manager)"]
    end

    subgraph MCPs["Modular MCP Tool Servers (mcp_servers/)"]
        M1["linux_os_mcp"]
        M2["linux_gui_mcp"]
        M3["browser_mcp (Playwright)"]
        M4["android_bridge_mcp"]
        M5["productivity_dev_mcp"]
        M6["scheduler_events_mcp"]
    end

    DC <-->|"WSS/WS + Audio RMS + Hotkeys"| WS
    AC <-->|"WSS/WS (LAN mDNS / WireGuard)"| WS
    WS <--> VOICE
    WS --> FAST
    VOICE --> FAST
    FAST -->|"Simple / <1s"| GATE
    FAST -->|"Complex / Multi-step"| DEEP
    DEEP --> GATE
    FAST <--> ROUTER
    DEEP <--> ROUTER
    DEEP <--> MEM
    SCHED --> DEEP
    GATE --> MCPH
    MCPH --> M1 & M2 & M3 & M4 & M5 & M6
    M4 -.->|"WS / ADB fallback"| AC
```

---

## 2. Host Hardware Profile & Tuned Model Allocation

Detected baseline host profile (Phase 0 Audit):
- **OS:** Ubuntu 22.04.5 LTS (`x86_64`, Kernel `6.8.0-149-generic`, `ubuntu:GNOME` on Wayland)
- **CPU:** 13th Gen Intel Core i5-1334U (10 cores / 12 threads)
- **Memory:** 15 GiB RAM + 9.5 GiB Swap
- **GPU:** Intel Integrated Graphics (`a721`, no discrete NVIDIA VRAM -> CPU/iGPU inference)

| Logical Slot | Default Local Model | RAM Footprint | Purpose |
| :--- | :--- | :--- | :--- |
| `FAST_MODEL` | `qwen2.5:1.5b` | ~1.0 GB | Sub-second voice intent routing, Fast Loop replies, single-tool dispatch |
| `REASONING_MODEL` | `qwen2.5:3b` | ~2.0 GB | Deep Loop LangGraph planning, coding, multi-step reflection |
| `VISION_MODEL` | `moondream:latest` | ~1.7 GB | Screen Q&A and Set-of-Mark (SoM) GUI grounding fallback |
| `EMBEDDING_MODEL` | `nomic-embed-text` | ~0.3 GB | Local vector embeddings for ChromaDB & Mem0 |
| **STT** | `faster-whisper` (`base.en`, `int8`) | ~0.3 GB | Streaming CPU speech-to-text |
| **TTS** | `Kokoro-82M` (fallback: `Piper`) | ~0.3 GB | Low-latency local speech synthesis |

> All slots are configured in `config/models.yaml` and can be swapped or pointed to any OpenAI-compatible endpoint via `.env` without code changes.

---

## 3. Real-Time Voice Listener State Machine & Barge-In

```mermaid
stateDiagram-v2
    [*] --> OFF
    OFF --> STANDBY : User clicks Tray/Tile/Hotkey
    STANDBY --> LIVE : openWakeWord detects wake word<br/>OR User toggles LIVE
    LIVE --> STANDBY : Silence timeout (configurable)
    LIVE --> OFF : Panic Kill Switch (Ctrl+Alt+Esc)<br/>OR User toggles OFF
    STANDBY --> OFF : User toggles OFF / Panic Kill Switch

    state LIVE {
        [*] --> Listening
        Listening --> Transcribing : Silero VAD speech_end
        Transcribing --> Thinking : faster-whisper final text
        Thinking --> Speaking : Fast/Deep Loop emits TTS chunks
        Speaking --> Listening : Playback finished
        Speaking --> Listening : BARGE-IN (Silero VAD speech_start)<br/>Stop playback & clear audio queue
    }
```

- **Unified Session Thread:** Verbal transcripts (`source="voice"`) and written prompts (`source="text"`) enter the exact same `SessionManager` conversation thread and shared memory.
- **Live Telemetry:** Brain broadcasts `audio_rms` frames (`0.0`–`1.0`) at ~20 Hz over WebSocket so both Desktop and Android voice orbs animate smoothly with mic/TTS amplitude.

---

## 4. Dual-Loop Execution & Accessibility-First Grounding

1. **Fast Loop (`brain/orchestrator/fast_loop.py`):**
   - Classifies incoming prompt: conversational reply, single Tier-0/1 tool call, or escalation to Deep Loop.
   - Streams immediate acknowledgment tokens to TTS/UI while dispatching background jobs.
2. **Deep Loop (`brain/orchestrator/deep_loop.py`):**
   - LangGraph state machine: `Plan -> Ground -> Act (via SafetyGate) -> Observe -> Reflect`.
   - Supports parallel execution of independent tasks, surfaced in the Desktop **Workspace Grid**.
   - **Skill Synthesis:** Verified multi-step trajectories can be saved into the local Skill Library as parameterized `/` slash commands.
3. **Accessibility-First GUI Grounding Order:**
   - **Linux:** `AT-SPI2` (`pyatspi`) -> `Set-of-Mark` screenshot + `VISION_MODEL` fallback. Input adapts automatically between Wayland (`ydotool`/`wtype`/portal) and X11 (`xdotool`).
   - **Browser:** Playwright DOM Accessibility Tree numeric element indexing (`click_element(id)`).
   - **Android:** `AccessibilityNodeInfo` XML hierarchy indexed list -> `Set-of-Mark` screenshot fallback.

---

## 5. 3-Tier Security Gate & Protocol Contracts

Every MCP tool invocation passes through `brain/safety/gate.py`:
- **Tier 0 (Auto-Execute):** Read-only inspection (files, windows, UI trees, notifications, stats).
- **Tier 1 (Auto-Execute + Audit Log):** Low-risk reversible local actions (open app, workspace file write, clipboard copy).
- **Tier 2 (Mandatory Human Approval):** Destructive shell commands (`rm`, `sudo`, `dd`, `kill`, `chmod`), writes outside workspace, outbound messages/emails, form submissions, package installs, financial apps. Blocks execution until user clicks **Approve** or speaks **"Approve"**.
- **Prompt Injection Defense:** All external data (web DOM, emails, notifications, OCR) is wrapped in `<untrusted_data source="...">...</untrusted_data>` delimiters; untrusted content can never auto-approve Tier 2 actions.
- **Panic Kill Switch:** `Ctrl + Alt + Esc` (Desktop) or `STOP ALL` (Android notification) immediately kills child subprocesses, halts active Deep Loops, clears job queue, and forces listener to `OFF`.

### WebSocket Message Envelope (JSON)
All client <-> brain messages use a typed envelope authenticated via `Authorization: Bearer <OPENAGENT_TOKEN>` (or `?token=` on initial WS upgrade):
```json
{
  "id": "uuid-v4",
  "type": "prompt | voice_state | audio_rms | tool_event | approval_request | approval_response | task_update | panic_stop | device_register",
  "device_id": "laptop-primary | android-pixel",
  "timestamp": "2026-12-01T12:00:00Z",
  "payload": {}
}
```

---

## 6. UI/UX Design Tokens & Shell System

- **Themes (`config/ui_themes.json`):**
  1. `aurora_glass` (Default): Deep translucent frosted glass (`backdrop-filter: blur(20px)`), soft slate/indigo gradients, hairline `rgba(255,255,255,0.10)` borders.
  2. `neon_pulse`: Obsidian glass with dynamic cyan/magenta/violet edge glows driven by live `audio_rms`.
  3. `pure_minimal`: Matte high-contrast surfaces, zero-distraction typography (`Inter` / `Plus Jakarta Sans` + `JetBrains Mono`).
- **Desktop Layout Presets:**
  1. `spotlight_orb` (Default): `Super + Space` floating launcher + edge-docked reactive voice pill.
  2. `dock_pill`: Bottom floating skill/device dock + minimal top status pill.
  3. `panel_drawer`: Anchored panel + slide-out command & notification drawer.
- **Parallel Task UX:** Multi-task Deep Loop runs render as an auto-tiling **Workspace Grid** of live agent cards with step progress, live stdout/browser preview, and pause/kill controls.
