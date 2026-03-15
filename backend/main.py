import asyncio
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

ANSI_RE = re.compile(r"\x1b(?:\[[0-9;]*[a-zA-Z]|\][^\x07]*(?:\x07|\x1b\\)|[()][A-B0-2]|[>=])")


def strip_ansi(text: str) -> str:
    return ANSI_RE.sub("", text)


class RunRequest(BaseModel):
    prompt: str
    working_dir: str = "."
    models: dict[str, str] = {}
    iterations: int = 1
    claude_effort: str = "max"
    codex_effort: str = "xhigh"


# run_id -> {"messages": [...], "processes": [...], "cancelled": bool}
runs: dict[str, dict] = {}


def build_cli_command(cli: str, model: str, prompt: str, claude_effort: str = "max", codex_effort: str = "xhigh") -> list[str]:
    if cli == "claude":
        return ["claude", "-p", "--model", model, "--effort", claude_effort, "--dangerously-skip-permissions", prompt]
    elif cli == "codex":
        return ["codex", "exec", prompt, "-m", model, "-c", f'model_reasoning_effort="{codex_effort}"', "--dangerously-bypass-approvals-and-sandbox"]
    elif cli == "gemini":
        return ["gemini", "-p", prompt, "-m", model, "-y"]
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
            cmd = build_cli_command(cli, model, request.prompt, request.claude_effort, request.codex_effort)
            tasks.append(stream_process(run_id, cli, iteration, cmd, request.working_dir))

        await asyncio.gather(*tasks)

    run["messages"].append({"type": "done"})


@app.get("/")
async def index():
    return FileResponse(os.path.join(FRONTEND_DIR, "index.html"))


@app.get("/api/models")
async def get_models():
    return MODELS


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
