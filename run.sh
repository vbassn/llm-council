#!/usr/bin/env bash
set -e

cd "$(dirname "$0")"
PORT="${PORT:-8080}"

if [ ! -d ".venv" ]; then
    python3 -m venv .venv
fi
.venv/bin/pip install -q -r requirements.txt

echo "========================================="
echo "  LLM Council"
echo "========================================="
echo "  Open: http://localhost:${PORT}"
echo "========================================="

.venv/bin/python -m uvicorn backend.main:app --port "$PORT" --host 0.0.0.0
