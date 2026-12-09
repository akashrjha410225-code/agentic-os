#!/usr/bin/env bash
set -euo pipefail

# OpenAgentOS — One-Command Development Launcher
# Starts Ollama (if installed), Central Brain (FastAPI + MCPs + Voice), and Desktop UI.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ ! -f "$ROOT_DIR/.env" ]; then
  cp "$ROOT_DIR/.env.example" "$ROOT_DIR/.env"
  TOKEN=$(openssl rand -hex 32)
  sed -i "s/^OPENAGENT_TOKEN=.*/OPENAGENT_TOKEN=${TOKEN}/" "$ROOT_DIR/.env"
  echo "[dev_up] Generated .env with a fresh OPENAGENT_TOKEN."
fi

set -a
# shellcheck disable=SC1091
source "$ROOT_DIR/.env"
set +a

PIDS=()
cleanup() {
  echo ""
  echo "[dev_up] Shutting down OpenAgentOS..."
  for pid in "${PIDS[@]:-}"; do
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
  echo "[dev_up] Stopped."
}
trap cleanup INT TERM EXIT

# 0. Clean up any stale Brain (8420) or Desktop UI (3420) processes from prior runs
for p in "${OPENAGENT_PORT:-8420}" 3420; do
  if command -v fuser >/dev/null 2>&1; then
    fuser -k "${p}/tcp" >/dev/null 2>&1 || true
  elif command -v lsof >/dev/null 2>&1; then
    lsof -tiTCP:"$p" -sTCP:LISTEN | xargs -r kill -9 2>/dev/null || true
  fi
done
pkill -f "python.*brain\.main" >/dev/null 2>&1 || true
pkill -f "next dev --port 3420" >/dev/null 2>&1 || true
sleep 0.8

# 1. Start Ollama if installed and not running
if command -v ollama >/dev/null 2>&1; then
  if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    echo "[dev_up] Starting Ollama server..."
    ollama serve >/tmp/openagent-ollama.log 2>&1 &
    PIDS+=($!)
    sleep 2
  fi
else
  echo "[dev_up] Warning: 'ollama' not found. Run ./scripts/bootstrap_linux.sh or configure OPENAI_COMPAT_BASE_URL in .env."
fi

# 2. Start Central Brain
PY_BIN="$ROOT_DIR/.venv/bin/python"
if [ ! -x "$PY_BIN" ]; then
  PY_BIN="$(command -v python3)"
fi

echo "[dev_up] Starting OpenAgentOS Central Brain on ${OPENAGENT_HOST:-0.0.0.0}:${OPENAGENT_PORT:-8420}..."
"$PY_BIN" -m brain.main &
BRAIN_PID=$!
PIDS+=("$BRAIN_PID")

for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${OPENAGENT_PORT:-8420}/health" >/dev/null 2>&1; then
    echo "[dev_up] Brain is healthy."
    break
  fi
  sleep 0.5
done

# 3. Start Desktop Client (Tauri v2 if cargo is available, else Next.js web shell)
if [ -f "$HOME/.cargo/env" ]; then
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi

if [ -d "$ROOT_DIR/desktop_client" ]; then
  cd "$ROOT_DIR/desktop_client"
  export NEXT_PUBLIC_BRAIN_URL="http://127.0.0.1:${OPENAGENT_PORT:-8420}"
  export NEXT_PUBLIC_OPENAGENT_TOKEN="${OPENAGENT_TOKEN:-change-me-local-dev-token}"
  export WEBKIT_DISABLE_DMABUF_RENDERER=1

  if command -v cargo >/dev/null 2>&1; then
    echo "[dev_up] Launching Tauri v2 Desktop Shell..."
    npm run tauri dev &
    PIDS+=($!)
  else
    echo "[dev_up] 'cargo' not installed — launching Next.js Desktop Shell at http://127.0.0.1:3420 ..."
    npm run dev &
    PIDS+=($!)
  fi
fi

echo "============================================================"
echo "  OpenAgentOS is running!"
echo "  Brain API : http://127.0.0.1:${OPENAGENT_PORT:-8420}/health"
echo "  Desktop UI: http://127.0.0.1:3420"
echo "  Press Ctrl+C to stop all services."
echo "============================================================"

wait
