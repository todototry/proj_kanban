#!/usr/bin/env bash
# Local-only. Binds 127.0.0.1 so the board is not exposed on the network.
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-12345}"

kill $(lsof -tiTCP:"$PORT" -sTCP:LISTEN) 2>/dev/null || true

if [[ ! -x .venv/bin/uvicorn ]]; then
  python3 -m venv .venv
fi

# Keep the existing virtualenv in sync with requirements on every launch.
.venv/bin/pip install -r requirements.txt

exec .venv/bin/uvicorn main:app --host 127.0.0.1 --port "$PORT"
