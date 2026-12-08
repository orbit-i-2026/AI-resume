"""Run CareerPilot AI locally with one command.

    python scripts/run.py              API + web, PostgreSQL/Redis/Mailpit in Docker (the standard dev setup)
    python scripts/run.py --lite       API + web with no Docker at all: SQLite, in-memory limits, local files
    python scripts/run.py --docker     the whole stack in Docker Compose (docker compose up --build)

Options:
    --demo              add demo accounts and published jobs (password: correct horse battery staple)
    --install           reinstall dependencies even if they are already installed
    --api-port N        API port (default 8000)
    --web-port N        web port (default 3000)

The first run installs the Python (uv) and Node (npm) dependencies. Settings come from services/api/.env
(copied from .env.example when missing). Press Ctrl+C to stop everything. Uses only the Python standard library.
"""

# ruff: noqa: S603, S607 - a developer launcher: it runs fixed local tools (uv, npm, docker, taskkill)
from __future__ import annotations

import argparse
import contextlib
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
API = ROOT / "services" / "api"
WEB = ROOT / "apps" / "web"
WINDOWS = os.name == "nt"
VENV_PY = API / ".venv" / ("Scripts/python.exe" if WINDOWS else "bin/python")
DEMO_PASSWORD = "correct horse battery staple"  # noqa: S105 - local demo accounts only


def say(msg: str) -> None:
    print(f"\n==> {msg}", flush=True)


def fail(msg: str) -> None:
    print(f"\nERROR: {msg}", file=sys.stderr, flush=True)
    sys.exit(1)


def tool(name: str) -> str:
    path = shutil.which(name)
    if not path:
        fail(f"'{name}' was not found on PATH. See README.md > System requirements.")
    assert path is not None
    return path


def run(cmd: list[str], cwd: Path = ROOT, env: dict[str, str] | None = None) -> None:
    print("   $ " + " ".join(cmd), flush=True)
    if subprocess.call(cmd, cwd=cwd, env=env) != 0:
        fail(f"command failed: {' '.join(cmd)}")


def port_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        return s.connect_ex(("127.0.0.1", port)) != 0


def read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, _, value = line.partition("=")
                values[key.strip()] = value.split(" #")[0].strip()
    return values


# --------------------------------------------------------------------------------------------------- setup


def ensure_env_file() -> None:
    env_file = API / ".env"
    if not env_file.exists():
        shutil.copy(ROOT / ".env.example", env_file)
        say(f"Created {env_file.relative_to(ROOT)} from .env.example (edit it to add API keys)")


def ensure_python_deps(force: bool) -> None:
    if VENV_PY.exists() and not force:
        return
    say("Installing Python dependencies (uv sync)")
    uv = shutil.which("uv")
    run([uv, "sync"] if uv else [sys.executable, "-m", "uv", "sync"], cwd=API)
    if not VENV_PY.exists():
        fail("uv sync did not create services/api/.venv. Install uv: pip install uv")


def ensure_node_deps(force: bool) -> None:
    if (WEB / "node_modules").exists() and not force:
        return
    say("Installing web dependencies (npm ci)")
    run([tool("npm"), "ci"], cwd=WEB)


def start_infra() -> None:
    docker = tool("docker")
    if subprocess.call([docker, "info"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) != 0:
        fail("Docker is not running. Start Docker Desktop, or run without Docker: python scripts/run.py --lite")
    say("Starting PostgreSQL, Redis and Mailpit in Docker")
    run([docker, "compose", "up", "-d", "--wait", "postgres", "redis", "mailpit"])


def api_env(args: argparse.Namespace) -> dict[str, str]:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(API)
    env["PYTHONUNBUFFERED"] = "1"
    if args.lite:
        data = API / ".data"
        data.mkdir(exist_ok=True)
        env.update(
            DATABASE_URL="sqlite:///" + (data / "careerpilot-lite.db").as_posix(),
            REDIS_URL="",  # rate limits fall back to memory
            TASK_MODE="inline",
            STORAGE_PROVIDER="local",
        )
    if args.web_port != 3000:  # the API only accepts requests from known web origins (CSRF / CORS)
        origins = json.loads(read_env_file(API / ".env").get("CORS_ORIGINS") or '["http://localhost:3000"]')
        origins += [f"http://localhost:{args.web_port}", f"http://127.0.0.1:{args.web_port}"]
        env["CORS_ORIGINS"] = json.dumps(origins)
        env["FRONTEND_URL"] = f"http://localhost:{args.web_port}"
    return env


def prepare_database(env: dict[str, str], lite: bool, demo: bool) -> None:
    py = str(VENV_PY)
    if lite:
        say("Preparing the SQLite database")
        code = (
            "import careerpilot.models\n"
            "from careerpilot.db import Base, get_engine\n"
            "Base.metadata.create_all(get_engine())\n"
        )
        run([py, "-c", code], cwd=API, env=env)
    else:
        say("Applying database migrations")
        run([py, "-m", "alembic", "upgrade", "head"], cwd=API, env=env)
    run([py, "-m", "careerpilot.cli", "seed-skills"], cwd=API, env=env)
    if demo:
        say("Adding demo data")
        run([py, str(ROOT / "scripts" / "seed_demo.py")], cwd=API, env=dict(env, LOG_LEVEL="WARNING"))


# --------------------------------------------------------------------------------------------------- run


def spawn(cmd: list[str], cwd: Path, env: dict[str, str]) -> subprocess.Popen[bytes]:
    kwargs: dict[str, object] = {}
    if WINDOWS:
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP  # type: ignore[attr-defined]
    else:
        kwargs["start_new_session"] = True
    return subprocess.Popen(cmd, cwd=cwd, env=env, **kwargs)  # type: ignore[call-overload]


def stop(proc: subprocess.Popen[bytes]) -> None:
    """Stop a process and everything it started (npm -> next, uvicorn -> reloader workers)."""
    if proc.poll() is not None:
        return
    if WINDOWS:
        subprocess.call(["taskkill", "/T", "/F", "/PID", str(proc.pid)], stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL)  # fmt: skip
    else:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            proc.wait(timeout=10)
        except (ProcessLookupError, subprocess.TimeoutExpired):
            os.killpg(proc.pid, signal.SIGKILL)


def wait_for(url: str, proc: subprocess.Popen[bytes], seconds: int) -> bool:
    deadline = time.time() + seconds
    while time.time() < deadline:
        if proc.poll() is not None:
            return False
        with contextlib.suppress(Exception), urllib.request.urlopen(url, timeout=2) as r:  # noqa: S310 - local URL
            if r.status < 500:
                return True
        time.sleep(1)
    return False


def run_local(args: argparse.Namespace) -> None:
    for name, port in (("API", args.api_port), ("web", args.web_port)):
        if not port_free(port):
            flag = "--api-port" if name == "API" else "--web-port"
            fail(f"Port {port} ({name}) is already in use. Stop whatever is using it, or pick another: {flag} N")

    ensure_env_file()
    ensure_python_deps(args.install)
    ensure_node_deps(args.install)
    if not args.lite:
        start_infra()
    env = api_env(args)
    prepare_database(env, args.lite, args.demo)

    say("Starting the API and the web app")
    api = spawn([str(VENV_PY), "-m", "uvicorn", "careerpilot.main:app", "--reload", "--reload-dir", "careerpilot",
                 "--host", "127.0.0.1", "--port", str(args.api_port)], API, env)  # fmt: skip
    web_env = dict(os.environ, API_INTERNAL_URL=f"http://127.0.0.1:{args.api_port}")
    web = spawn([tool("npm"), "run", "dev", "--", "--port", str(args.web_port)], WEB, web_env)
    procs = [api, web]

    try:
        if not wait_for(f"http://127.0.0.1:{args.api_port}/api/v1/health/live", api, 90):
            fail("The API did not start; see its log above.")
        if not wait_for(f"http://localhost:{args.web_port}/login", web, 180):
            fail("The web app did not start; see its log above.")
        mode = "lite (SQLite, no Docker)" if args.lite else "Docker PostgreSQL + Redis"
        lines = [
            f"CareerPilot AI is running  [{mode}]",
            f"  Web app   http://localhost:{args.web_port}",
            f"  API docs  http://127.0.0.1:{args.api_port}/api/docs",
        ]
        if not args.lite:
            lines.append("  Mailpit   http://localhost:8025")
        if args.demo:
            lines += [
                f"  Demo logins (password: {DEMO_PASSWORD})",
                "    job seeker  ada@example.org",
                "    employer    hr@acme-corp.example",
                "    admin       admin@example.org",
            ]
        lines.append("Press Ctrl+C to stop.")
        say("\n".join(lines))
        while all(p.poll() is None for p in procs):
            time.sleep(1)
        print("\nA process exited; stopping the rest.", flush=True)
    except KeyboardInterrupt:
        print("\nStopping...", flush=True)
    finally:
        for p in procs:
            stop(p)


def run_docker(args: argparse.Namespace) -> None:
    say("Starting the full stack with Docker Compose (first build takes a few minutes)")
    print("   Web http://localhost:3000 · API docs http://localhost:8000/api/docs · Mailpit http://localhost:8025")
    print(
        '   Create an admin: docker compose exec api python -m careerpilot.cli create-admin you@example.com "Your Name"'
    )
    with contextlib.suppress(KeyboardInterrupt):
        subprocess.call([tool("docker"), "compose", "up", "--build"], cwd=ROOT)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--lite", action="store_true", help="no Docker: SQLite and in-memory limits")
    mode.add_argument("--docker", action="store_true", help="run the whole stack in Docker Compose")
    parser.add_argument("--demo", action="store_true", help="add demo accounts and jobs")
    parser.add_argument("--install", action="store_true", help="reinstall dependencies")
    parser.add_argument("--api-port", type=int, default=8000)
    parser.add_argument("--web-port", type=int, default=3000)
    args = parser.parse_args()
    run_docker(args) if args.docker else run_local(args)


if __name__ == "__main__":
    main()
