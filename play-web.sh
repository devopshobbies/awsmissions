#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -d .venv ]]; then
  echo "No .venv found. Run ./install.sh first." >&2
  exit 1
fi
source .venv/bin/activate

if ! python3 -c "import fastapi, uvicorn, websockets" 2>/dev/null; then
  echo "Installing web UI dependencies..."
  pip install -q -r requirements-web.txt
fi

exec python3 -m webui.server "$@"
