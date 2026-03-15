# LLM Council Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local web panel that runs the same prompt across Claude Code, Codex CLI, and Gemini CLI in parallel and displays results side by side.

**Architecture:** FastAPI backend spawns CLI subprocesses and streams their output over WebSocket. Vanilla HTML/JS/CSS frontend displays three-column results with per-CLI model selection, iteration support, and real-time streaming.

**Tech Stack:** Python (FastAPI, Uvicorn), vanilla HTML/JS/CSS, WebSocket, asyncio subprocesses.

**Spec:** `docs/superpowers/specs/2026-03-16-llm-council-design.md`

---

## File Map

| File | Responsibility |
|------|---------------|
| `backend/__init__.py` | Package marker (empty) |
| `backend/models.py` | Model lists per CLI with defaults (single source of truth) |
| `backend/main.py` | FastAPI app: routes, WebSocket, subprocess orchestration, ANSI stripping |
| `frontend/index.html` | SPA shell with controls and result columns |
| `frontend/app.js` | Frontend logic: API calls, WebSocket, DOM updates, tabs |
| `frontend/style.css` | Layout and styling |
| `.gitignore` | Ignore `.venv/`, `__pycache__/`, `*.pyc` |
| `requirements.txt` | Python dependencies |
| `run.sh` | Bootstrap venv + launch uvicorn |

---

## Chunk 1: Project Scaffold & Models

### Task 1: Project scaffold

**Files:**
- Create: `.gitignore`
- Create: `requirements.txt`
- Create: `run.sh`
- Create: `backend/__init__.py`

- [ ] **Step 1: Initialize git repo**

```bash
cd /Users/vasnas/scratch/llm-council
git init
```

- [ ] **Step 2: Create `.gitignore`**

```
.venv/
__pycache__/
*.pyc
.DS_Store
```

- [ ] **Step 3: Create `requirements.txt`**

```
fastapi>=0.115.0
uvicorn[standard]>=0.30.0
websockets>=12.0
```

- [ ] **Step 4: Create `run.sh`**

```bash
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
```

```bash
chmod +x run.sh
```

- [ ] **Step 5: Create `backend/__init__.py`**

Empty file.

- [ ] **Step 6: Commit**

```bash
git add .gitignore requirements.txt run.sh backend/__init__.py
git commit -m "scaffold: project skeleton with run script and dependencies"
```

---

### Task 2: Model definitions

**Files:**
- Create: `backend/models.py`

- [ ] **Step 1: Create `backend/models.py`**

```python
MODELS = {
    "claude": {
        "models": ["opus", "sonnet", "haiku"],
        "default": "opus",
    },
    "codex": {
        "models": [
            "gpt-5.4",
            "gpt-5.3-codex",
            "gpt-5.3-codex-spark",
            "gpt-4.1",
            "o3",
            "o4-mini",
        ],
        "default": "gpt-5.4",
    },
    "gemini": {
        "models": [
            "gemini-2.5-pro",
            "gemini-3.1-pro-preview",
            "gemini-3-pro-preview",
            "gemini-3-flash-preview",
            "gemini-2.5-flash",
            "gemini-2.5-flash-lite",
        ],
        "default": "gemini-2.5-pro",
    },
}
```

- [ ] **Step 2: Commit**

```bash
git add backend/models.py
git commit -m "feat: add model definitions for claude, codex, gemini"
```

---

## Chunk 2: Backend — FastAPI App

### Task 3: Minimal FastAPI app with static serving and models endpoint

**Files:**
- Create: `backend/main.py`
- Create: `frontend/index.html` (placeholder)

- [ ] **Step 1: Create placeholder `frontend/index.html`**

```html
<!DOCTYPE html>
<html><body><h1>LLM Council</h1></body></html>
```

- [ ] **Step 2: Create `backend/main.py` with app setup, static mount, root route, and models endpoint**

```python
import asyncio
import json
import os
import re
import uuid

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend.models import MODELS

app = FastAPI()

FRONTEND_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "frontend")
app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")


@app.get("/")
async def index():
    return FileResponse(os.path.join(FRONTEND_DIR, "index.html"))


@app.get("/api/models")
async def get_models():
    return MODELS
```

- [ ] **Step 3: Verify the server starts**

```bash
cd /Users/vasnas/scratch/llm-council
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m uvicorn backend.main:app --port 8080
```

Open `http://localhost:8080` — should show "LLM Council". Open `http://localhost:8080/api/models` — should return the model JSON.

- [ ] **Step 4: Commit**

```bash
git add backend/main.py frontend/index.html
git commit -m "feat: fastapi app with static serving and models endpoint"
```

---

### Task 4: Run orchestration — POST /api/run, subprocess execution, WebSocket streaming

**Files:**
- Modify: `backend/main.py`

- [ ] **Step 1: Add ANSI stripping helper, run state storage, and Pydantic request model to `backend/main.py`**

Append after the imports and before the routes:

```python
ANSI_RE = re.compile(r"\x1b(?:\[[0-9;]*[a-zA-Z]|\][^\x07]*(?:\x07|\x1b\\)|[()][A-B0-2]|[>=])")


def strip_ansi(text: str) -> str:
    return ANSI_RE.sub("", text)


class RunRequest(BaseModel):
    prompt: str
    working_dir: str = "."
    models: dict[str, str] = {}
    iterations: int = 1


# run_id -> {"messages": [...], "processes": [...], "cancelled": bool}
runs: dict[str, dict] = {}
```

- [ ] **Step 2: Add `POST /api/run` endpoint**

This endpoint validates the working directory, creates a run entry, and kicks off the orchestration as a background task.

```python
def build_cli_command(cli: str, model: str, prompt: str) -> list[str]:
    if cli == "claude":
        return ["claude", "-p", "--model", model, prompt]
    elif cli == "codex":
        return ["codex", "exec", prompt, "-m", model]
    elif cli == "gemini":
        return ["gemini", "-p", prompt, "-m", model]
    raise ValueError(f"Unknown CLI: {cli}")


async def stream_process(run_id: str, cli: str, iteration: int, cmd: list[str], cwd: str):
    run = runs[run_id]
    msg = {"type": "status", "cli": cli, "iteration": iteration, "status": "running"}
    run["messages"].append(msg)

    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            cwd=cwd,
        )
        run["processes"].append(proc)

        async for line in proc.stdout:
            if run["cancelled"]:
                break
            text = strip_ansi(line.decode("utf-8", errors="replace")).rstrip("\n")
            if text:
                msg = {"type": "output", "cli": cli, "iteration": iteration, "line": text}
                run["messages"].append(msg)

        await proc.wait()

        if run["cancelled"]:
            status = "cancelled"
        elif proc.returncode == 0:
            status = "done"
        else:
            err_msg = {"type": "error", "cli": cli, "iteration": iteration, "error": f"exit code {proc.returncode}"}
            run["messages"].append(err_msg)
            status = "error"

    except Exception as e:
        status = "error"
        err_msg = {"type": "error", "cli": cli, "iteration": iteration, "error": str(e)}
        run["messages"].append(err_msg)

    done_msg = {"type": "status", "cli": cli, "iteration": iteration, "status": status}
    run["messages"].append(done_msg)


async def run_orchestrator(run_id: str, request: RunRequest):
    run = runs[run_id]
    clis = ["claude", "codex", "gemini"]

    for iteration in range(1, request.iterations + 1):
        if run["cancelled"]:
            break

        tasks = []
        for cli in clis:
            model = request.models.get(cli, MODELS[cli]["default"])
            cmd = build_cli_command(cli, model, request.prompt)
            tasks.append(stream_process(run_id, cli, iteration, cmd, request.working_dir))

        await asyncio.gather(*tasks)

    run["messages"].append({"type": "done"})


@app.post("/api/run")
async def start_run(request: RunRequest):
    abs_dir = os.path.abspath(os.path.expanduser(request.working_dir))
    if not os.path.isdir(abs_dir):
        return JSONResponse(status_code=400, content={"error": f"Directory not found: {request.working_dir}"})

    request.working_dir = abs_dir
    run_id = uuid.uuid4().hex[:8]
    runs[run_id] = {"messages": [], "processes": [], "cancelled": False}

    asyncio.create_task(run_orchestrator(run_id, request))

    return {"run_id": run_id}
```

- [ ] **Step 3: Add `POST /api/run/{run_id}/cancel` endpoint**

```python
@app.post("/api/run/{run_id}/cancel")
async def cancel_run(run_id: str):
    run = runs.get(run_id)
    if not run:
        return JSONResponse(status_code=404, content={"error": "Run not found"})

    run["cancelled"] = True
    for proc in run["processes"]:
        try:
            proc.terminate()
        except ProcessLookupError:
            pass

    return {"status": "cancelled"}
```

- [ ] **Step 4: Add `WS /api/run/{run_id}/stream` endpoint**

The WebSocket sends all buffered messages first, then polls for new ones.

```python
@app.websocket("/api/run/{run_id}/stream")
async def stream_run(websocket: WebSocket, run_id: str):
    await websocket.accept()

    run = runs.get(run_id)
    if not run:
        await websocket.send_json({"type": "error", "cli": "", "iteration": 0, "error": "Run not found"})
        await websocket.close()
        return

    cursor = 0
    try:
        while True:
            messages = run["messages"]
            if cursor < len(messages):
                for msg in messages[cursor:]:
                    await websocket.send_json(msg)
                    if msg.get("type") == "done":
                        await websocket.close()
                        return
                cursor = len(messages)
            await asyncio.sleep(0.1)
    except WebSocketDisconnect:
        pass
```

- [ ] **Step 5: Verify server starts and endpoints respond**

```bash
.venv/bin/python -m uvicorn backend.main:app --port 8080
```

Test with curl:
```bash
curl -X POST http://localhost:8080/api/run -H 'Content-Type: application/json' -d '{"prompt": "say hello", "working_dir": ".", "models": {"claude": "haiku"}, "iterations": 1}'
```

Should return `{"run_id": "..."}`.

- [ ] **Step 6: Commit**

```bash
git add backend/main.py
git commit -m "feat: run orchestration with subprocess streaming, cancel, and websocket"
```

---

## Chunk 3: Frontend

### Task 5: HTML shell

**Files:**
- Modify: `frontend/index.html`

- [ ] **Step 1: Write `frontend/index.html`**

Replace the placeholder with the full SPA shell containing: prompt textarea, working directory input, three model dropdowns (empty, populated by JS), run-multiple checkbox with iteration count input, run/cancel buttons, iteration tabs, and three result columns.

```html
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>LLM Council</title>
    <link rel="stylesheet" href="/static/style.css">
</head>
<body>
    <header>
        <h1>LLM Council</h1>
    </header>

    <main>
        <section id="controls">
            <textarea id="prompt" placeholder="Enter your prompt..." rows="5"></textarea>

            <div id="options-row">
                <div class="option">
                    <label for="working-dir">Working Directory</label>
                    <input type="text" id="working-dir" value="." />
                </div>

                <div class="option">
                    <label for="model-claude">Claude</label>
                    <select id="model-claude"></select>
                </div>

                <div class="option">
                    <label for="model-codex">Codex</label>
                    <select id="model-codex"></select>
                </div>

                <div class="option">
                    <label for="model-gemini">Gemini</label>
                    <select id="model-gemini"></select>
                </div>
            </div>

            <div id="iteration-row">
                <label>
                    <input type="checkbox" id="multi-run" />
                    Run multiple iterations
                </label>
                <input type="number" id="iteration-count" min="2" max="50" value="3" disabled />
            </div>

            <div id="button-row">
                <button id="run-btn">Run</button>
                <button id="cancel-btn" style="display:none;">Cancel</button>
            </div>
        </section>

        <section id="results" style="display:none;">
            <div id="tabs"></div>
            <div id="columns">
                <div class="column">
                    <div class="col-header"><span class="cli-name" id="header-claude">Claude</span> <span id="status-claude" class="status"></span></div>
                    <pre id="output-claude"></pre>
                </div>
                <div class="column">
                    <div class="col-header"><span class="cli-name" id="header-codex">Codex</span> <span id="status-codex" class="status"></span></div>
                    <pre id="output-codex"></pre>
                </div>
                <div class="column">
                    <div class="col-header"><span class="cli-name" id="header-gemini">Gemini</span> <span id="status-gemini" class="status"></span></div>
                    <pre id="output-gemini"></pre>
                </div>
            </div>
        </section>
    </main>

    <script src="/static/app.js"></script>
</body>
</html>
```

- [ ] **Step 2: Commit**

```bash
git add frontend/index.html
git commit -m "feat: html shell with controls and result columns"
```

---

### Task 6: CSS styling

**Files:**
- Create: `frontend/style.css`

- [ ] **Step 1: Write `frontend/style.css`**

Dark theme, three-column layout, styled controls. Keep it concise.

```css
* { margin: 0; padding: 0; box-sizing: border-box; }

body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, monospace;
    background: #1a1a2e;
    color: #e0e0e0;
    padding: 20px;
    max-width: 1400px;
    margin: 0 auto;
}

header h1 {
    font-size: 1.5rem;
    margin-bottom: 20px;
    color: #fff;
}

#controls {
    background: #16213e;
    border-radius: 8px;
    padding: 20px;
    margin-bottom: 20px;
}

#prompt {
    width: 100%;
    background: #0f3460;
    color: #e0e0e0;
    border: 1px solid #333;
    border-radius: 4px;
    padding: 12px;
    font-family: inherit;
    font-size: 0.95rem;
    resize: vertical;
}

#options-row {
    display: flex;
    gap: 16px;
    margin-top: 12px;
    flex-wrap: wrap;
}

.option {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
    min-width: 150px;
}

.option label {
    font-size: 0.8rem;
    color: #aaa;
    text-transform: uppercase;
    letter-spacing: 0.5px;
}

.option input, .option select {
    background: #0f3460;
    color: #e0e0e0;
    border: 1px solid #333;
    border-radius: 4px;
    padding: 8px;
    font-size: 0.9rem;
}

#iteration-row {
    margin-top: 12px;
    display: flex;
    align-items: center;
    gap: 12px;
}

#iteration-count {
    width: 70px;
    background: #0f3460;
    color: #e0e0e0;
    border: 1px solid #333;
    border-radius: 4px;
    padding: 6px 8px;
    font-size: 0.9rem;
}

#button-row {
    margin-top: 16px;
    display: flex;
    gap: 12px;
}

#run-btn, #cancel-btn {
    padding: 10px 32px;
    border: none;
    border-radius: 4px;
    font-size: 1rem;
    cursor: pointer;
    font-weight: 600;
}

#run-btn {
    background: #e94560;
    color: #fff;
}

#run-btn:hover { background: #c73e54; }
#run-btn:disabled { background: #555; cursor: not-allowed; }

#cancel-btn {
    background: #444;
    color: #fff;
}

#cancel-btn:hover { background: #666; }

#tabs {
    display: flex;
    gap: 4px;
    margin-bottom: 8px;
}

.tab {
    padding: 6px 16px;
    background: #16213e;
    color: #aaa;
    border: 1px solid #333;
    border-radius: 4px 4px 0 0;
    cursor: pointer;
    font-size: 0.85rem;
}

.tab.active {
    background: #0f3460;
    color: #fff;
    border-bottom-color: #0f3460;
}

#columns {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 12px;
}

.column {
    background: #16213e;
    border-radius: 8px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
}

.col-header {
    background: #0f3460;
    padding: 10px 14px;
    font-weight: 600;
    display: flex;
    justify-content: space-between;
    align-items: center;
}

.column pre {
    padding: 14px;
    flex: 1;
    overflow: auto;
    white-space: pre-wrap;
    word-wrap: break-word;
    font-size: 0.85rem;
    line-height: 1.5;
    min-height: 300px;
    max-height: 600px;
}

.status { font-size: 0.8rem; }
.status.running { color: #f0c040; }
.status.done { color: #4ade80; }
.status.error { color: #f87171; }
.status.cancelled { color: #aaa; }

@keyframes spin { to { transform: rotate(360deg); } }
.spinner {
    display: inline-block;
    width: 12px;
    height: 12px;
    border: 2px solid #f0c040;
    border-top-color: transparent;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
    margin-right: 6px;
    vertical-align: middle;
}
```

- [ ] **Step 2: Commit**

```bash
git add frontend/style.css
git commit -m "feat: dark theme styling with three-column layout"
```

---

### Task 7: Frontend JavaScript

**Files:**
- Create: `frontend/app.js`

- [ ] **Step 1: Write `frontend/app.js`**

Handles: fetching models to populate dropdowns, starting runs, WebSocket streaming, iteration tabs, cancel.

```javascript
(function () {
    const promptEl = document.getElementById("prompt");
    const workDirEl = document.getElementById("working-dir");
    const multiRunEl = document.getElementById("multi-run");
    const iterCountEl = document.getElementById("iteration-count");
    const runBtn = document.getElementById("run-btn");
    const cancelBtn = document.getElementById("cancel-btn");
    const resultsEl = document.getElementById("results");
    const tabsEl = document.getElementById("tabs");

    const clis = ["claude", "codex", "gemini"];
    let currentRunId = null;
    let ws = null;
    // iteration -> { claude: "...", codex: "...", gemini: "..." }
    let outputs = {};
    // iteration -> { claude: "running", codex: "done", gemini: "" }
    let statuses = {};
    let activeTab = 1;
    let totalIterations = 1;

    // Toggle iteration count input
    multiRunEl.addEventListener("change", () => {
        iterCountEl.disabled = !multiRunEl.checked;
    });

    // Fetch models and populate dropdowns
    async function loadModels() {
        const res = await fetch("/api/models");
        const data = await res.json();
        for (const cli of clis) {
            const sel = document.getElementById("model-" + cli);
            sel.innerHTML = "";
            for (const m of data[cli].models) {
                const opt = document.createElement("option");
                opt.value = m;
                opt.textContent = m;
                if (m === data[cli].default) opt.selected = true;
                sel.appendChild(opt);
            }
        }
    }

    function setRunning(active) {
        runBtn.style.display = active ? "none" : "";
        cancelBtn.style.display = active ? "" : "none";
        runBtn.disabled = active;
        promptEl.disabled = active;
    }

    function renderTabs() {
        tabsEl.innerHTML = "";
        if (totalIterations <= 1) return;
        for (let i = 1; i <= totalIterations; i++) {
            const tab = document.createElement("div");
            tab.className = "tab" + (i === activeTab ? " active" : "");
            tab.textContent = "Run " + i;
            tab.addEventListener("click", () => {
                activeTab = i;
                renderTabs();
                renderOutputs();
            });
            tabsEl.appendChild(tab);
        }
    }

    function renderOutputs() {
        const data = outputs[activeTab] || {};
        for (const cli of clis) {
            document.getElementById("output-" + cli).textContent = data[cli] || "";
        }
        renderStatuses();
    }

    function renderStatuses() {
        const s = statuses[activeTab] || {};
        for (const cli of clis) {
            const el = document.getElementById("status-" + cli);
            const status = s[cli] || "";
            el.className = "status " + status;
            if (status === "running") {
                el.innerHTML = '<span class="spinner"></span>running';
            } else {
                el.textContent = status;
            }
        }
    }

    async function startRun() {
        const prompt = promptEl.value.trim();
        if (!prompt) return;

        totalIterations = multiRunEl.checked ? parseInt(iterCountEl.value, 10) || 1 : 1;
        activeTab = 1;
        outputs = {};
        statuses = {};
        for (let i = 1; i <= totalIterations; i++) {
            outputs[i] = { claude: "", codex: "", gemini: "" };
            statuses[i] = { claude: "", codex: "", gemini: "" };
        }

        resultsEl.style.display = "";
        setRunning(true);
        renderTabs();
        renderOutputs();

        const models = {};
        for (const cli of clis) {
            models[cli] = document.getElementById("model-" + cli).value;
            // Update column headers with selected model
            document.getElementById("header-" + cli).textContent =
                cli.charAt(0).toUpperCase() + cli.slice(1) + " (" + models[cli] + ")";
        }

        const res = await fetch("/api/run", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                prompt: prompt,
                working_dir: workDirEl.value,
                models: models,
                iterations: totalIterations,
            }),
        });

        if (!res.ok) {
            const err = await res.json();
            alert(err.error || "Failed to start run");
            setRunning(false);
            return;
        }

        const { run_id } = await res.json();
        currentRunId = run_id;

        const proto = location.protocol === "https:" ? "wss:" : "ws:";
        ws = new WebSocket(proto + "//" + location.host + "/api/run/" + run_id + "/stream");

        ws.onmessage = (event) => {
            const msg = JSON.parse(event.data);

            if (msg.type === "output") {
                if (!outputs[msg.iteration]) outputs[msg.iteration] = { claude: "", codex: "", gemini: "" };
                outputs[msg.iteration][msg.cli] += msg.line + "\n";
                if (msg.iteration === activeTab) {
                    document.getElementById("output-" + msg.cli).textContent = outputs[activeTab][msg.cli];
                    // Auto-scroll
                    const pre = document.getElementById("output-" + msg.cli);
                    pre.scrollTop = pre.scrollHeight;
                }
            } else if (msg.type === "status") {
                if (!statuses[msg.iteration]) statuses[msg.iteration] = { claude: "", codex: "", gemini: "" };
                statuses[msg.iteration][msg.cli] = msg.status;
                if (msg.iteration === activeTab) {
                    renderStatuses();
                }
            } else if (msg.type === "error") {
                setStatus(msg.cli, "error");
                if (!outputs[msg.iteration]) outputs[msg.iteration] = { claude: "", codex: "", gemini: "" };
                outputs[msg.iteration][msg.cli] += "\n[ERROR] " + msg.error + "\n";
                if (msg.iteration === activeTab) {
                    document.getElementById("output-" + msg.cli).textContent = outputs[activeTab][msg.cli];
                }
            } else if (msg.type === "done") {
                setRunning(false);
                currentRunId = null;
            }
        };

        ws.onerror = () => {
            setRunning(false);
        };

        ws.onclose = () => {
            setRunning(false);
        };
    }

    async function cancelRun() {
        if (!currentRunId) return;
        await fetch("/api/run/" + currentRunId + "/cancel", { method: "POST" });
    }

    runBtn.addEventListener("click", startRun);
    cancelBtn.addEventListener("click", cancelRun);

    // Ctrl+Enter to run
    promptEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            startRun();
        }
    });

    loadModels();
})();
```

- [ ] **Step 2: Commit**

```bash
git add frontend/app.js
git commit -m "feat: frontend js with model loading, websocket streaming, tabs, and cancel"
```

---

## Chunk 4: Integration Test & Polish

### Task 8: End-to-end manual test

- [ ] **Step 1: Start the server**

```bash
cd /Users/vasnas/scratch/llm-council
./run.sh
```

- [ ] **Step 2: Open `http://localhost:8080` in browser**

Verify:
1. Model dropdowns are populated with correct options and defaults (Claude=opus, Codex=gpt-5.4, Gemini=gemini-2.5-pro)
2. Enter a simple prompt like "say hello in one sentence"
3. Set working directory to `/Users/vasnas/scratch/llm-council`
4. Click Run — all three columns should stream output in parallel
5. Status indicators show running → done
6. Check "Run multiple", set to 2, run again — tabs appear, both iterations work
7. Test Cancel button during a run
8. Test invalid working directory — should show error alert

- [ ] **Step 3: Fix any issues found**

- [ ] **Step 4: Final commit**

```bash
git add -A
git commit -m "fix: address issues from integration testing"
```
