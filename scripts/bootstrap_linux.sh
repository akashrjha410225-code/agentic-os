#!/usr/bin/env bash
set -euo pipefail

# OpenAgentOS — Automated Linux Bootstrap Script
# Audits hardware, installs open-source system dependencies, configures Python 3.11+ venv,
# installs Ollama (if needed), and pulls hardware-tuned local models.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "============================================================"
echo "  OpenAgentOS Bootstrap (100% Open-Source & Local-First)"
echo "============================================================"

# 1. Hardware & Display Audit
TOTAL_RAM_GB=$(awk '/MemTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)
SESSION_TYPE="${XDG_SESSION_TYPE:-unknown}"
HAS_NVIDIA=0
VRAM_GB=0
if command -v nvidia-smi >/dev/null 2>&1; then
  HAS_NVIDIA=1
  VRAM_MB=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -n1 || echo "0")
  VRAM_GB=$((VRAM_MB / 1024))
fi

echo "[Audit] RAM: ${TOTAL_RAM_GB} GiB | Display: ${SESSION_TYPE} | NVIDIA GPU: ${HAS_NVIDIA} (${VRAM_GB} GiB VRAM)"

# Select hardware-tuned Ollama models
if [ "$HAS_NVIDIA" -eq 1 ] && [ "$VRAM_GB" -ge 12 ]; then
  FAST_MODEL="qwen2.5:3b"
  REASONING_MODEL="qwen2.5-coder:14b"
  VISION_MODEL="qwen2.5vl:7b"
elif [ "$HAS_NVIDIA" -eq 1 ] && [ "$VRAM_GB" -ge 6 ]; then
  FAST_MODEL="qwen2.5:3b"
  REASONING_MODEL="qwen2.5-coder:7b"
  VISION_MODEL="qwen2.5vl:3b"
elif [ "$TOTAL_RAM_GB" -ge 24 ]; then
  FAST_MODEL="qwen2.5:3b"
  REASONING_MODEL="qwen2.5:7b"
  VISION_MODEL="moondream:latest"
else
  # Tuned for 15-16 GiB CPU/iGPU laptops (e.g., Intel i5-1334U)
  FAST_MODEL="qwen2.5:1.5b"
  REASONING_MODEL="qwen2.5:3b"
  VISION_MODEL="moondream:latest"
fi
EMBED_MODEL="nomic-embed-text"

echo "[Models] Fast=$FAST_MODEL | Reasoning=$REASONING_MODEL | Vision=$VISION_MODEL | Embed=$EMBED_MODEL"

# 2. System Packages (Ubuntu/Debian)
if command -v apt-get >/dev/null 2>&1; then
  echo "[System] Checking Ubuntu/Debian packages (may prompt for sudo)..."
  PKGS=(
    build-essential pkg-config curl git openssl
    portaudio19-dev libportaudio2 libsndfile1 ffmpeg pulseaudio-utils espeak-ng
    python3-gi gir1.2-atspi-2.0
    wl-clipboard grim slurp xdotool xclip
    iproute2 nano vim btrfs-progs xfsprogs
    libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev
  )
  if [ "$SESSION_TYPE" = "wayland" ]; then
    PKGS+=(wtype ydotool)
  fi
  sudo apt-get update -qq
  sudo apt-get install -y "${PKGS[@]}" || echo "[Warn] Some optional apt packages failed; continuing."
fi

# 3. Rust / Cargo (Required for Tauri v2 Desktop Client)
if ! command -v cargo >/dev/null 2>&1; then
  echo "[Rust] Installing rustup/cargo for Tauri v2..."
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi

# 4. Python 3.11+ Virtual Environment
PY_BIN=""
for candidate in python3.12 python3.11 python3; do
  if command -v "$candidate" >/dev/null 2>&1; then
    VER=$("$candidate" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')
    MAJOR=$(echo "$VER" | cut -d. -f1)
    MINOR=$(echo "$VER" | cut -d. -f2)
    if [ "$MAJOR" -ge 3 ] && [ "$MINOR" -ge 11 ]; then
      PY_BIN="$(command -v "$candidate")"
      break
    fi
  fi
done

if [ -z "$PY_BIN" ]; then
  echo "[Error] Python 3.11+ is required. Please install python3.11 or python3.12."
  exit 1
fi

echo "[Python] Using $PY_BIN"
TORCH_INDEX_ARGS=()
if [ "$HAS_NVIDIA" -eq 0 ]; then
  TORCH_INDEX_ARGS=(--index-strategy unsafe-best-match --extra-index-url https://download.pytorch.org/whl/cpu)
fi

if command -v uv >/dev/null 2>&1; then
  uv venv --python "$PY_BIN" .venv
  # shellcheck disable=SC1091
  source .venv/bin/activate
  if [ -f requirements.txt ]; then
    uv pip install "${TORCH_INDEX_ARGS[@]}" -r requirements.txt
  fi
else
  "$PY_BIN" -m venv .venv
  # shellcheck disable=SC1091
  source .venv/bin/activate
  pip install --upgrade pip
  if [ -f requirements.txt ]; then
    pip install -r requirements.txt
  fi
fi

# 5. Ollama Installation & Model Pull
if ! command -v ollama >/dev/null 2>&1; then
  echo "[Ollama] Installing Ollama..."
  curl -fsSL https://ollama.com/install.sh | sh
fi

if ! pgrep -x ollama >/dev/null 2>&1; then
  echo "[Ollama] Starting ollama serve in background..."
  nohup ollama serve >/tmp/ollama-openagent.log 2>&1 &
  sleep 3
fi

echo "[Ollama] Pulling tuned local models..."
ollama pull "$FAST_MODEL"
ollama pull "$REASONING_MODEL"
ollama pull "$VISION_MODEL"
ollama pull "$EMBED_MODEL"

# 6. Environment & Directories
mkdir -p "$ROOT_DIR/workspace" "$ROOT_DIR/data"
if [ ! -f "$ROOT_DIR/.env" ]; then
  cp "$ROOT_DIR/.env.example" "$ROOT_DIR/.env"
  TOKEN=$(openssl rand -hex 32)
  sed -i "s/^OPENAGENT_TOKEN=.*/OPENAGENT_TOKEN=${TOKEN}/" "$ROOT_DIR/.env"
  echo "[Auth] Generated .env with a fresh random OPENAGENT_TOKEN."
fi

echo "============================================================"
echo "  Bootstrap complete! Next: run ./scripts/dev_up.sh"
echo "============================================================"
