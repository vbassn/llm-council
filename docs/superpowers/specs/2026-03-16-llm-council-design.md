# LLM Council — Design Spec

## Overview

A local web panel that runs the same prompt across Claude Code, Codex CLI, and Gemini CLI in parallel, displaying results side by side for comparison.

## Architecture

```
browser (localhost:8080)
   │
   ├── GET /                        → index.html
   ├── GET /static/*                → app.js, style.css
   ├── GET /api/models              → model lists per CLI
   ├── POST /api/run                → starts a run (returns run_id)
   ├── POST /api/run/{run_id}/cancel → cancel a running run
   └── WS /api/run/{run_id}/stream  → real-time output from all 3 CLIs
```

Single FastAPI app. One `run.sh` to bootstrap venv and start uvicorn on port 8080 (configurable via `PORT` env var). Frontend is vanilla HTML/JS/CSS served as static files. Same pattern as dtcc-command-center.

## Tech Stack

- **Backend:** Python, FastAPI, Uvicorn
- **Frontend:** Vanilla HTML/JS/CSS (no build step)
- **Communication:** REST (start runs, get models) + WebSocket (stream output)
- **Subprocess:** `asyncio.create_subprocess_exec` for each CLI (arguments passed as list, no shell interpolation)

## Frontend Layout

### Top Section — Controls

- **Prompt textarea** — large, full width
- **Working directory** — text input, defaults to `.`
- **Three model dropdowns** — one per CLI (Claude, Codex, Gemini), side by side, populated from `GET /api/models`
- **"Run multiple" checkbox** — when checked, shows integer input for iteration count
- **"Run" button** / **"Cancel" button** (shown when a run is active)

### Bottom Section — Results

- Three columns: **Claude | Codex | Gemini**
- Each column has a header with CLI name + selected model
- Status indicator per column: spinner (running) / done / error
- When multiple iterations: tab bar above columns ("Run 1 | Run 2 | Run 3 ..."), clicking a tab swaps content in all three columns
- Output streams in real-time as plain text with ANSI codes stripped

## API

### `GET /api/models`

Response:
```json
{
  "claude": {"models": ["opus", "sonnet", "haiku"], "default": "opus"},
  "codex": {"models": ["gpt-5.4", "gpt-5.3-codex", "gpt-5.3-codex-spark", "gpt-4.1", "o3", "o4-mini"], "default": "gpt-5.4"},
  "gemini": {"models": ["gemini-2.5-pro", "gemini-3.1-pro-preview", "gemini-3-pro-preview", "gemini-3-flash-preview", "gemini-2.5-flash", "gemini-2.5-flash-lite"], "default": "gemini-2.5-pro"}
}
```

### `POST /api/run`

Request:
```json
{
  "prompt": "explain this code",
  "working_dir": "/Users/vasnas/some/project",
  "models": {
    "claude": "opus",
    "codex": "gpt-5.4",
    "gemini": "gemini-2.5-pro"
  },
  "iterations": 3
}
```

Validation: `working_dir` must be an existing directory. Returns 400 if not.

Response:
```json
{
  "run_id": "a1b2c3d4"
}
```

Run ID generated via `uuid.uuid4().hex[:8]`.

### `POST /api/run/{run_id}/cancel`

Sends SIGTERM to all running subprocesses for this run. Returns `{"status": "cancelled"}`.

### `WS /api/run/{run_id}/stream`

Client connects immediately after `POST /api/run` returns. Server buffers all messages so late-connecting clients receive the full history.

Streams JSON messages:
```json
{"type": "output", "cli": "claude", "iteration": 1, "line": "Here is my answer..."}
{"type": "status", "cli": "codex", "iteration": 1, "status": "running"}
{"type": "status", "cli": "gemini", "iteration": 2, "status": "done"}
{"type": "error", "cli": "claude", "iteration": 1, "error": "process exited with code 1"}
{"type": "done"}
```

If the WebSocket disconnects mid-run, subprocesses continue running (results are buffered and available on reconnect).

## Subprocess Execution

For each iteration, spawn all 3 CLIs in parallel via `asyncio.create_subprocess_exec` (arguments as list, not shell string):

- `["claude", "-p", "--model", model, prompt]`
- `["codex", "exec", prompt, "-m", model]`
- `["gemini", "-p", prompt, "-m", model]`

All run with `cwd` set to the user-specified working directory. Stdout and stderr are merged and streamed line-by-line into the WebSocket as `output` messages. ANSI escape codes are stripped server-side before sending.

Iterations run sequentially: all 3 CLIs in iteration N must complete before iteration N+1 starts.

Multiple concurrent runs are supported — each run is stored in a dict keyed by `run_id`.

## Model Options

### Claude Code
- `opus` (default)
- `sonnet`
- `haiku`

### Codex CLI
- `gpt-5.4` (default)
- `gpt-5.3-codex`
- `gpt-5.3-codex-spark`
- `gpt-4.1`
- `o3`
- `o4-mini`

### Gemini CLI
- `gemini-2.5-pro` (default)
- `gemini-3.1-pro-preview`
- `gemini-3-pro-preview`
- `gemini-3-flash-preview`
- `gemini-2.5-flash`
- `gemini-2.5-flash-lite`

## Project Structure

```
llm-council/
├── backend/
│   ├── __init__.py      # Package marker
│   ├── main.py          # FastAPI app, routes, WebSocket, subprocess mgmt
│   └── models.py        # Model lists per CLI (single source of truth)
├── frontend/
│   ├── index.html       # SPA shell (references /static/app.js, /static/style.css)
│   ├── app.js           # All frontend logic
│   └── style.css        # Styling
├── .gitignore           # .venv/, __pycache__/, *.pyc
├── requirements.txt     # fastapi, uvicorn, websockets
└── run.sh               # Bootstrap venv + start server on PORT (default 8080)
```
