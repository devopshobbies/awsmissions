#!/usr/bin/env python3
"""AWSMissions web UI: a thin FastAPI layer over the existing game engine.

The mission content (mission.yaml, setup.sh, validate.sh, hints, solutions,
debriefs), progress.json and the LocalStack lifecycle are reused as-is, so the
terminal game and the web UI stay interchangeable. Run only one of them at a
time: both own the same LocalStack container.
"""

from __future__ import annotations

import argparse
import asyncio
import atexit
import fcntl
import json
import os
import pty
import pwd
import re
import shutil
import signal
import struct
import subprocess
import sys
import termios
import threading
import time
import webbrowser
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlparse

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import uvicorn
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from engine import localstack
from engine.certificate import render_certificate, save_certificate
from engine.engine import (
    LEVELS_PATH,
    PROGRESS_PATH,
    SANDBOX_ROOT,
    build_detailed_hint,
    is_playable,
    load_levels,
    load_mission,
    level_path,
    module_completed,
    playable_levels,
)
from engine.player import PlayerProgress
from engine.reset import mission_env
from engine.ui import _rank_info

STATIC_DIR = Path(__file__).resolve().parent / "static"
DATA_DIR = Path(os.environ.get("AWSMISSIONS_DATA") or REPO_ROOT)
PROGRESS_FILE = DATA_DIR / "progress.json"
SHELL_USER = os.environ.get("AWSMISSIONS_SHELL_USER")  # when running as root, the terminal drops to this user
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
SETUP_TIMEOUT = 180
VALIDATE_TIMEOUT = 120
MAX_OUTPUT = 200_000
MAX_FILE_BYTES = 256 * 1024
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
# Files in a level directory that are part of the game, not player artifacts.
ENGINE_FILES = {"setup.sh", "validate.sh", "solution.md", "debrief.md", "mission.yaml"}
TERMINAL_RC = SANDBOX_ROOT / ".awsmissions-bashrc"
TERMINAL_RC_TEXT = r"""# Rc file for the AWSMissions web terminal (rewritten on every server start).
unset HISTFILE
export PS1='\[\e[1;33m\]awsmissions\[\e[0m\] \[\e[1;36m\]\W\[\e[0m\] \$ '
export EDITOR="${EDITOR:-$(command -v nano || command -v vi)}"
awslocal() { command aws "$@"; }
# AWS CLI tab completion
complete -C aws_completer aws
complete -C aws_completer awslocal
alias ll='ls -la'
printf '\e[2mAWS env preset for LocalStack. Mission files live here.\e[0m\n'
"""


# ─── Levels and files ─────────────────────────────────────────────────────────

_levels_cache: dict = {"mtime": None, "levels": []}


def levels() -> list[dict]:
    mtime = LEVELS_PATH.stat().st_mtime
    if _levels_cache["mtime"] != mtime:
        _levels_cache.update(mtime=mtime, levels=load_levels())
    return _levels_cache["levels"]


def get_level(level_id: int) -> dict:
    for level in levels():
        if level["id"] == level_id:
            return level
    raise HTTPException(404, f"Unknown mission {level_id}")


def helper_names(level: dict) -> list[str]:
    """Player-facing artifacts that ship with a level (policy.json, alarm.json, incident.md, ...)."""
    return sorted(
        p.name
        for p in level_path(level).iterdir()
        if p.is_file() and p.name not in ENGINE_FILES and not p.name.startswith("hint-")
    )


def sandbox_dir(level: dict) -> Path:
    return SANDBOX_ROOT / level["path"]


@lru_cache(maxsize=1)
def shell_identity() -> pwd.struct_passwd | None:
    """The user the terminal runs as. Only used when the server itself is root (the container)."""
    return pwd.getpwnam(SHELL_USER) if SHELL_USER and os.geteuid() == 0 else None


def hand_over(path: Path) -> None:
    """Give a sandbox path to the terminal user so the shell can edit what the server wrote."""
    who = shell_identity()
    if who is None:
        return
    for item in [path, *(path.rglob("*") if path.is_dir() else [])]:
        os.chown(item, who.pw_uid, who.pw_gid, follow_symlinks=False)


def prepare_sandbox(level: dict, reset: bool = False) -> Path:
    """Per-level scratch directory where `aws ... file://x.json` commands run.

    The terminal engine only copies six hard-coded filenames, which leaves 22
    solutions pointing at files that are missing from the sandbox. Copy every
    helper file instead.
    """
    target = sandbox_dir(level)
    if reset and target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True, exist_ok=True)
    for name in helper_names(level):
        if not (target / name).exists():
            shutil.copy2(level_path(level) / name, target / name)
    hand_over(target)
    return target


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace") if path.exists() else ""


def check_name(name: str) -> str:
    if not NAME_RE.match(name):
        raise HTTPException(400, "File names may use letters, digits, dot, dash and underscore only.")
    return name


# ─── Runtime state ────────────────────────────────────────────────────────────


def run_capture(args: list[str], cwd: Path, timeout: int) -> tuple[int, str, str, bool]:
    env = mission_env()
    env.update(AWS_PAGER="", PAGER="cat", NO_COLOR="1")
    proc = subprocess.Popen(
        args,
        cwd=cwd,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        start_new_session=True,
    )
    timed_out = False
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        out, err = proc.communicate()
        timed_out = True
    return proc.returncode, out[:MAX_OUTPUT], err[:MAX_OUTPUT], timed_out


class PtySession:
    """A real bash running on a pseudo-terminal in the mission sandbox."""

    def __init__(self, cwd: Path, cols: int, rows: int) -> None:
        SANDBOX_ROOT.mkdir(parents=True, exist_ok=True)
        TERMINAL_RC.write_text(TERMINAL_RC_TEXT, encoding="utf-8")
        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        env = mission_env()
        env.update(TERM="xterm-256color", COLORTERM="truecolor", AWS_PAGER="")
        drop: dict = {}
        who = shell_identity()
        if who is not None:
            os.fchown(slave, who.pw_uid, who.pw_gid)
            env.update(HOME=who.pw_dir, USER=who.pw_name, LOGNAME=who.pw_name)
            drop = {"user": who.pw_uid, "group": who.pw_gid, "extra_groups": []}
        env.setdefault("LANG", "C.UTF-8")
        # The stub makes the pty the controlling terminal (job control, Ctrl+C), then becomes bash.
        stub = "import fcntl,os,sys,termios;fcntl.ioctl(0,termios.TIOCSCTTY,0);os.execvp(sys.argv[1],sys.argv[1:])"
        try:
            self.proc = subprocess.Popen(
                [sys.executable, "-c", stub, "bash", "--rcfile", str(TERMINAL_RC), "-i"],
                cwd=cwd, env=env, stdin=slave, stdout=slave, stderr=slave, start_new_session=True, close_fds=True, **drop,
            )
        except Exception:
            os.close(master)
            raise
        finally:
            os.close(slave)
        os.set_blocking(master, False)
        self.master = master
        self.closed = False

    def resize(self, cols: int, rows: int) -> None:
        if not self.closed:
            fcntl.ioctl(self.master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    def kill(self) -> None:
        if self.closed:
            return
        self.closed = True
        try:
            os.killpg(self.proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            self.proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            pass
        try:
            os.close(self.master)
        except OSError:
            pass


terminals: set[PtySession] = set()
terminals_lock = threading.Lock()


def kill_terminals() -> None:
    with terminals_lock:
        sessions = list(terminals)
        terminals.clear()
    for session in sessions:
        session.kill()


atexit.register(kill_terminals)


class Runtime:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.progress = PlayerProgress(PROGRESS_FILE)
        self.active_id: int | None = None  # level whose broken environment is live
        self.launched_at = 0.0
        self.job: dict = {"state": "idle", "level_id": None, "message": "", "log": ""}

    def set_job(self, **fields) -> None:
        with self.lock:
            self.job.update(fields)

    def launch(self, level: dict) -> None:
        with self.lock:
            if self.job["state"] == "running":
                raise HTTPException(409, "Another mission is still being prepared.")
            self.active_id = None
            self.job = {"state": "running", "level_id": level["id"], "message": "Starting", "log": ""}
            kill_terminals()
            self.progress.set_current_level(level["id"])
        threading.Thread(target=self._provision, args=(level,), daemon=True).start()

    def _provision(self, level: dict) -> None:
        log = ""
        try:
            prepare_sandbox(level, reset=True)
            self.set_job(message="Restarting LocalStack")
            localstack.reset()
            self.set_job(message="Seeding the broken environment")
            setup = level_path(level) / "setup.sh"
            if setup.exists():
                code, out, err, timed_out = run_capture(["bash", str(setup)], level_path(level), SETUP_TIMEOUT)
                log = out + err
                if timed_out:
                    raise RuntimeError("setup.sh timed out")
                if code != 0:
                    raise RuntimeError(f"setup.sh exited with {code}")
            with self.lock:
                self.active_id = level["id"]
                self.launched_at = time.time()
                self.job = {"state": "ok", "level_id": level["id"], "message": "Ready", "log": log}
        except subprocess.CalledProcessError as exc:
            detail = (exc.stderr or exc.stdout or str(exc)).strip()[:800]
            self.set_job(state="error", message=f"Docker command failed: {detail}", log=log)
        except Exception as exc:  # surfaced to the UI, never swallowed
            self.set_job(state="error", message=str(exc), log=log)


rt = Runtime()
_health_cache: dict = {"at": 0.0, "value": {}}


def health() -> dict:
    if time.time() - _health_cache["at"] < 4:
        return _health_cache["value"]
    docker = localstack.docker_available()
    value = {
        "docker": docker,
        "aws_cli": localstack.aws_cli_available(),
        "localstack": bool(docker and localstack.is_running()),
    }
    _health_cache.update(at=time.time(), value=value)
    return value


def require_ready(level_id: int) -> dict:
    level = get_level(level_id)
    if rt.job["state"] == "running":
        raise HTTPException(409, "The environment is still being prepared.")
    if rt.active_id != level_id:
        raise HTTPException(409, "Launch this mission first to create its environment.")
    return level


# ─── App ──────────────────────────────────────────────────────────────────────

app = FastAPI(title="AWSMissions", docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def local_only_guard(request: Request, call_next):
    # Blocks DNS rebinding (Host check) and cross-site requests (Origin and JSON
    # content-type checks). This server can run commands, so it must only
    # answer the page it served itself.
    host = (request.headers.get("host") or "").rsplit(":", 1)[0].strip("[]")
    if host not in LOCAL_HOSTS:
        return JSONResponse({"detail": "Forbidden host"}, status_code=403)
    if request.method not in ("GET", "HEAD"):
        origin = request.headers.get("origin")
        if origin and urlparse(origin).hostname not in LOCAL_HOSTS:
            return JSONResponse({"detail": "Forbidden origin"}, status_code=403)
        if not (request.headers.get("content-type") or "").startswith("application/json"):
            return JSONResponse({"detail": "Content-Type must be application/json"}, status_code=415)
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; "
        "frame-ancestors 'none'; form-action 'none'"
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-store"
    return response


class PlayerIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)


class FileIn(BaseModel):
    content: str = Field(max_length=MAX_FILE_BYTES)


@app.get("/api/health")
def api_health() -> dict:
    return health()


def public_level(level: dict, completed: set[int]) -> dict:
    return {
        "id": level["id"],
        "title": level["name"],
        "difficulty": level["difficulty"],
        "xp": level["xp"],
        "number": level["module_level_number"],
        "playable": is_playable(level),
        "completed": level["id"] in completed,
    }


def player_summary() -> dict:
    data = rt.progress.data
    title, xp, target, floor = _rank_info(int(data.get("total_xp", 0)))
    return {
        "name": data.get("player_name"),
        "xp": xp,
        "rank": title,
        "rank_floor": floor,
        "rank_target": target,
        "completed": len(data.get("completed_levels", [])),
        "certificates": data.get("module_certificates", []),
    }


@app.get("/api/state")
def api_state() -> dict:
    with rt.lock:
        completed = set(rt.progress.data.get("completed_levels", []))
        all_levels = levels()
        modules: list[dict] = []
        for level in all_levels:
            if not modules or modules[-1]["name"] != level["module_name"]:
                modules.append({"name": level["module_name"], "title": level["module_title"], "levels": []})
            modules[-1]["levels"].append(public_level(level, completed))
        playable = playable_levels(all_levels)
        recommended = next((lv["id"] for lv in playable if lv["id"] not in completed), None)
        return {
            "player": player_summary(),
            "total": len(playable),
            "current_level_id": int(rt.progress.data.get("current_level_id", 1)),
            "recommended_id": recommended,
            "active_level_id": rt.active_id,
            "job": dict(rt.job),
            "health": health(),
            "modules": modules,
        }


@app.get("/api/job")
def api_job() -> dict:
    with rt.lock:
        return {"job": dict(rt.job), "active_level_id": rt.active_id}


@app.post("/api/player")
def api_player(body: PlayerIn) -> dict:
    with rt.lock:
        rt.progress.set_player_name(body.name.strip() or "Cloud Engineer")
        return player_summary()


def revealed_hints(level: dict, used: int, mission: dict) -> list[dict]:
    hints: list[dict] = []
    files = 0
    while (level_path(level) / f"hint-{files + 1}.txt").exists():
        files += 1
    for number in range(1, min(used, files) + 1):
        hints.append({"number": number, "text": read_text(level_path(level) / f"hint-{number}.txt").strip(), "deep": False})
    if used > files:
        hints.append({"number": files + 1, "text": build_detailed_hint(level, mission), "deep": True})
    return hints


@app.get("/api/missions/{level_id}")
def api_mission(level_id: int) -> dict:
    level = get_level(level_id)
    mission = load_mission(level)
    with rt.lock:
        used = int(rt.progress.data["hint_state"].get(str(level_id), 0))
        completed = level_id in rt.progress.data["completed_levels"]
    all_playable = [lv["id"] for lv in playable_levels(levels())]
    index = all_playable.index(level_id) if level_id in all_playable else -1
    return {
        "id": level_id,
        "title": mission.get("name", level["name"]),
        "description": mission.get("description", level["description"]),
        "objective": mission.get("objective", level["objective"]),
        "difficulty": mission.get("difficulty", level["difficulty"]),
        "xp": int(mission.get("xp", level["xp"])),
        "expected_time": mission.get("expected_time"),
        "concepts": mission.get("concepts", []),
        "module": level["module_title"],
        "number": level["module_level_number"],
        "playable": is_playable(level),
        "completed": completed,
        "hints_used": used,
        "hints": revealed_hints(level, used, mission),
        "files": helper_names(level),
        "next_id": all_playable[index + 1] if 0 <= index < len(all_playable) - 1 else None,
    }


@app.post("/api/missions/{level_id}/launch")
def api_launch(level_id: int) -> dict:
    level = get_level(level_id)
    if not is_playable(level):
        raise HTTPException(409, "This mission is scaffolded and cannot be played yet.")
    state = health()
    missing = [name for name, ok in (("Docker", state["docker"]), ("AWS CLI", state["aws_cli"])) if not ok]
    if missing:
        _health_cache["at"] = 0.0
        raise HTTPException(412, f"Missing prerequisites: {', '.join(missing)}. Run ./install.sh.")
    rt.launch(level)
    return {"job": dict(rt.job)}


def ws_origin_ok(ws: WebSocket) -> bool:
    # Browsers do not apply CORS to WebSockets, so a shell endpoint must check
    # Origin itself: only the page this server served may open a terminal.
    host_header = ws.headers.get("host", "")
    origin = ws.headers.get("origin", "")
    if host_header.rsplit(":", 1)[0].strip("[]") not in LOCAL_HOSTS or not origin:
        return False
    parsed = urlparse(origin)
    return parsed.hostname in LOCAL_HOSTS and parsed.netloc == host_header


@app.websocket("/ws/terminal/{level_id}")
async def ws_terminal(ws: WebSocket, level_id: int) -> None:
    if not ws_origin_ok(ws):
        await ws.close(code=4403)
        return
    await ws.accept()
    try:
        level = require_ready(level_id)
    except HTTPException as exc:
        await ws.close(code=4409, reason=str(exc.detail)[:120])
        return

    def dim(name: str, default: int, low: int, high: int) -> int:
        try:
            return max(low, min(high, int(ws.query_params.get(name, default))))
        except ValueError:
            return default

    session = PtySession(prepare_sandbox(level), dim("cols", 80, 10, 500), dim("rows", 24, 2, 200))
    with terminals_lock:
        terminals.add(session)
    loop = asyncio.get_running_loop()
    output: asyncio.Queue[bytes | None] = asyncio.Queue()

    def on_readable() -> None:
        try:
            data = os.read(session.master, 65536)
        except BlockingIOError:
            return
        except OSError:  # EIO once the shell has exited and the pty is closed
            data = b""
        output.put_nowait(data or None)
        if not data:
            loop.remove_reader(session.master)

    async def pump_output() -> None:
        try:
            while (data := await output.get()) is not None:
                await ws.send_bytes(data)
        except (WebSocketDisconnect, RuntimeError):
            pass  # the browser went away; the finally block below cleans up

    async def write_input(data: bytes) -> None:
        while data and not session.closed:
            try:
                data = data[os.write(session.master, data):]
            except BlockingIOError:
                await asyncio.sleep(0.01)
            except OSError:
                return

    loop.add_reader(session.master, on_readable)
    pump = asyncio.ensure_future(pump_output())
    incoming = asyncio.ensure_future(ws.receive())
    try:
        while True:
            done, _ = await asyncio.wait({incoming, pump}, return_when=asyncio.FIRST_COMPLETED)
            if pump in done:  # the shell exited (or the browser left) and the queue is drained
                try:
                    await ws.send_text(json.dumps({"type": "exit"}))
                except (WebSocketDisconnect, RuntimeError):
                    pass
                break
            message = incoming.result()
            if message["type"] == "websocket.disconnect":
                break
            try:
                event = json.loads(message.get("text") or "{}")
                if event.get("type") == "input":
                    await write_input(str(event.get("data", ""))[:65536].encode("utf-8"))
                elif event.get("type") == "resize":
                    session.resize(max(10, min(500, int(event["cols"]))), max(2, min(200, int(event["rows"]))))
            except (ValueError, KeyError, TypeError, OSError):
                pass  # ignore malformed control messages
            incoming = asyncio.ensure_future(ws.receive())
    finally:
        try:
            loop.remove_reader(session.master)
        except (ValueError, OSError):
            pass
        incoming.cancel()
        pump.cancel()
        session.kill()
        with terminals_lock:
            terminals.discard(session)
        try:
            await ws.close(code=1000)
        except (WebSocketDisconnect, RuntimeError):
            pass  # already closed by the browser


@app.post("/api/missions/{level_id}/check")
def api_check(level_id: int) -> dict:
    level = require_ready(level_id)
    code, out, err, timed_out = run_capture(["bash", str(level_path(level) / "validate.sh")], level_path(level), VALIDATE_TIMEOUT)
    output = (out + ("\n" + err if err else "")).strip()
    if timed_out:
        output += "\nValidator timed out."
    if code != 0:
        return {"success": False, "output": output}

    with rt.lock:
        elapsed = int(time.time() - rt.launched_at)
        first = rt.progress.add_completion(level["id"], int(level["xp"]), elapsed)
        certificate = None
        if module_completed(levels(), rt.progress, level["module_name"]) and rt.progress.award_module_certificate(level["module_name"]):
            text = render_certificate(level["module_title"], rt.progress.data.get("player_name") or "Cloud Engineer")
            save_certificate(DATA_DIR, level["module_name"], text)
            certificate = {"module": level["module_title"], "text": text}
        active = [lv["id"] for lv in playable_levels(levels())]
        index = active.index(level["id"])
        return {
            "success": True,
            "output": output,
            "xp_awarded": int(level["xp"]) if first else 0,
            "first_completion": first,
            "elapsed_seconds": elapsed,
            "certificate": certificate,
            "next_id": active[index + 1] if index + 1 < len(active) else None,
            "player": player_summary(),
        }


@app.post("/api/missions/{level_id}/hint")
def api_hint(level_id: int) -> dict:
    level = get_level(level_id)
    mission = load_mission(level)
    with rt.lock:
        number = rt.progress.record_hint(str(level_id))
    path = level_path(level) / f"hint-{number}.txt"
    if path.exists():
        return {"number": number, "text": read_text(path).strip(), "deep": False}
    return {"number": number, "text": build_detailed_hint(level, mission), "deep": True}


@app.get("/api/missions/{level_id}/solution")
def api_solution(level_id: int) -> dict:
    return {"markdown": read_text(level_path(get_level(level_id)) / "solution.md")}


@app.get("/api/missions/{level_id}/debrief")
def api_debrief(level_id: int) -> dict:
    return {"markdown": read_text(level_path(get_level(level_id)) / "debrief.md")}


@app.get("/api/missions/{level_id}/files")
def api_files(level_id: int) -> dict:
    level = get_level(level_id)
    folder = prepare_sandbox(level)
    originals = set(helper_names(level))
    files = []
    for path in sorted(p for p in folder.iterdir() if p.is_file()):
        files.append({"name": path.name, "content": read_text(path), "original": path.name in originals})
    return {"cwd": str(folder.relative_to(REPO_ROOT)), "files": files}


@app.put("/api/missions/{level_id}/files/{name}")
def api_file_save(level_id: int, name: str, body: FileIn) -> dict:
    level = get_level(level_id)
    folder = prepare_sandbox(level)
    target = folder / check_name(name)
    if not target.exists() and sum(1 for p in folder.iterdir() if p.is_file()) >= 30:
        raise HTTPException(400, "Too many files in this sandbox.")
    tmp = target.with_name(f".{target.name}.tmp")
    tmp.write_text(body.content, encoding="utf-8")
    tmp.replace(target)
    hand_over(target)
    return {"name": target.name, "original": target.name in set(helper_names(level))}


@app.post("/api/missions/{level_id}/files/{name}/reset")
def api_file_reset(level_id: int, name: str) -> dict:
    level = get_level(level_id)
    if check_name(name) not in helper_names(level):
        raise HTTPException(404, "Only files that ship with the mission can be restored.")
    folder = prepare_sandbox(level)
    shutil.copy2(level_path(level) / name, folder / name)
    hand_over(folder / name)
    return {"name": name, "content": read_text(folder / name)}


@app.delete("/api/missions/{level_id}/files/{name}")
def api_file_delete(level_id: int, name: str) -> dict:
    level = get_level(level_id)
    if check_name(name) in helper_names(level):
        raise HTTPException(400, "Mission files cannot be deleted. Use restore instead.")
    target = prepare_sandbox(level) / name
    target.unlink(missing_ok=True)
    return {"deleted": name}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/assets", StaticFiles(directory=STATIC_DIR), name="assets")


def main() -> int:
    parser = argparse.ArgumentParser(description="AWSMissions web UI")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--open", action="store_true", help="open the browser on start")
    parser.add_argument("--reset-progress", action="store_true")
    args = parser.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if not LEVELS_PATH.exists():
        print("levels.json is missing. Run ./install.sh first.", file=sys.stderr)
        return 1
    if args.reset_progress:
        PROGRESS_FILE.unlink(missing_ok=True)
        rt.progress = PlayerProgress(PROGRESS_FILE)

    url = f"http://127.0.0.1:{args.port}"
    print(f"AWSMissions web UI: {url}  (Ctrl+C to stop)")
    if args.open:
        threading.Timer(1.0, webbrowser.open, [url]).start()
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning", timeout_graceful_shutdown=2)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
