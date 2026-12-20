"""Self-contained Linux target installer. Exit codes are mapped to safe messages by install.py."""

import fcntl
import hashlib
import http.client
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

BASE = Path.home() / ".fleetmuster"
CURRENT = BASE / "current"
UNIT = Path.home() / ".config/systemd/user/fleetmuster-agent.service"
ADDRESS = ("127.0.0.1", 7070)
UNIT_TEXT = """[Unit]
Description=fleetmuster monitoring agent

[Service]
ExecStart="%h/.fleetmuster/current/venv/bin/python" -I "%h/.fleetmuster/current/run.py"
UMask=0077
Restart=on-failure
RestartSec=10
NoNewPrivileges=yes

[Install]
WantedBy=default.target
"""

# Writing the PID only after binding means a conflicting listener cannot pass verification.
RUNNER = """
import os, socket, sys
from pathlib import Path
import uvicorn

release = Path(__file__).resolve().parent
sys.path.insert(0, str(release))
os.environ["FLEETMUSTER_ACTIVITY_TOKEN"] = (release / "token").read_text()
server = uvicorn.Server(uvicorn.Config("agent.main:app", proxy_headers=False, access_log=False))
with socket.socket() as sock:
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 7070))
    (release / "pid").write_text(str(os.getpid()))
    server.run(sockets=[sock])
"""


def run(*command, failure=None, timeout=10):
    try:
        result = subprocess.run(command, timeout=timeout, stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if result.returncode == 0:
            return True
    except (OSError, subprocess.TimeoutExpired):
        pass
    if failure:
        sys.exit(failure)
    return False


def prepare(release, data, checksum):
    source = release / "agent"
    (source / "metrics").mkdir(parents=True)
    for name, contents in data["files"].items():
        (source / name).write_text(contents)
    (release / "token").write_text(data["token"])
    (release / "run.py").write_text(RUNNER)
    venv = release / "venv"
    python = venv / "bin/python"
    requirements = source / "requirements.txt"
    # Non-interactive SSH sessions may omit the user's uv installation from PATH.
    uv = shutil.which("uv") or shutil.which("uv", path=str(Path.home() / ".local/bin"))
    if uv:
        run(uv, "venv", "--python", sys.executable, venv, failure=24, timeout=30)
        run(uv, "pip", "install", "--python", python, "-r", requirements, failure=25, timeout=360)
    else:
        if run(sys.executable, "-I", "-m", "venv", venv, timeout=60):
            pip = [python, "-I", "-m", "pip"]
        else:
            # Some distributions package ensurepip separately from venv.
            run(sys.executable, "-I", "-m", "venv", "--without-pip", venv, failure=24, timeout=30)
            pip = [sys.executable, "-I", "-m", "pip", "--python", python]
            run(*pip, "--version", failure=24)
        run(*pip, "--disable-pip-version-check", "install", "-r", requirements, failure=25, timeout=360)
    run(python, "-I", "-c", "import fastapi, psutil, uvicorn", failure=25)
    (release / "checksum").write_text(checksum)


def command():
    return [str(CURRENT / "venv/bin/python"), "-I", str(CURRENT / "run.py")]


def managed_pid(release):
    try:
        pid = int((release / "pid").read_text())
        if pid > 1:
            proc = Path("/proc") / str(pid)
            args = (proc / "cmdline").read_bytes().split(b"\0")
            if proc.stat().st_uid == os.getuid() and args == [os.fsencode(s) for s in command()] + [b""]:
                return pid
    except (OSError, ValueError):
        pass
    return None


def version(release):
    if not managed_pid(release):
        return None
    client = http.client.HTTPConnection(*ADDRESS, timeout=1)
    try:
        client.request("GET", "/api/v1/metrics")
        response = client.getresponse()
        if response.status == 200:
            return json.loads(response.read(4 << 20)).get("version")
    except (OSError, ValueError, http.client.HTTPException):
        pass
    finally:
        client.close()


def stop(release, service):
    if service:
        run("systemctl", "--user", "stop", UNIT.name, failure=28)
    elif pid := managed_pid(release):
        # A stale PID file must never allow us to signal an unrelated process.
        try:
            fd = os.pidfd_open(pid)
            try:
                if managed_pid(release) == pid:
                    signal.pidfd_send_signal(fd, signal.SIGTERM)
            finally:
                os.close(fd)
        except ProcessLookupError:
            pass
        except (AttributeError, OSError):
            sys.exit(27)
    for _ in range(60):
        if not managed_pid(release):
            return
        time.sleep(.1)
    sys.exit(27)


def start(release, service):
    if CURRENT.resolve() != release:
        with tempfile.TemporaryDirectory(dir=BASE) as folder:
            link = Path(folder) / "next"
            link.symlink_to(release.name)
            link.replace(CURRENT)
    if service:
        run("systemctl", "--user", "start", UNIT.name, failure=28)
    else:
        subprocess.Popen(command(), cwd=release, start_new_session=True, stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        if installed := version(release):
            return installed
        time.sleep(.1)
    sys.exit(29)


def deploy(release, previous):
    service = run("systemctl", "--user", "show-environment", timeout=3)
    if UNIT.is_symlink() or (UNIT.exists() and UNIT.read_text() != UNIT_TEXT):
        sys.exit(31)
    if UNIT.exists() and not service:
        sys.exit(28)
    if service and not UNIT.exists():
        UNIT.parent.mkdir(parents=True, exist_ok=True)
        with UNIT.open("x") as unit:
            unit.write(UNIT_TEXT)
        run("systemctl", "--user", "daemon-reload", failure=28)
    if service:
        run("systemctl", "--user", "enable", UNIT.name, failure=28)
    if service:
        (release / "service").touch()
    if previous:
        stop(previous, service and (previous / "service").exists())
    try:
        return start(release, service)
    except (SystemExit, OSError):
        try:
            stop(release, service)
            if previous:
                was_service = (previous / "service").exists()
                if service and not was_service:
                    run("systemctl", "--user", "disable", UNIT.name)
                start(previous, was_service)
            else:
                CURRENT.unlink(missing_ok=True)
                if service:
                    run("systemctl", "--user", "disable", UNIT.name)
        except (SystemExit, OSError):
            sys.exit(30)
        raise


def main():
    os.umask(0o077)
    BASE.mkdir(exist_ok=True)
    if BASE.is_symlink() or BASE.stat().st_uid != os.getuid() or BASE.stat().st_mode & 0o077:
        sys.exit(23)
    lock = os.open(BASE, os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit(22)
    raw = sys.stdin.buffer.read()
    checksum = hashlib.sha256(raw + RUNNER.encode()).hexdigest()
    previous = None
    unchanged = False
    if CURRENT.is_symlink() or CURRENT.exists():
        previous = CURRENT.resolve()
        if (not CURRENT.is_symlink() or previous.parent != BASE or not previous.name.startswith("release-")
                or not (previous / "checksum").is_file()):
            sys.exit(23)
        unchanged = (previous / "checksum").read_text() == checksum
        if unchanged and (installed := version(previous)):
            return installed
    if not previous or not managed_pid(previous):
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind(ADDRESS)
            except OSError:
                sys.exit(26)
        # A detached agent may have stopped after reboot. Reuse its installed dependencies.
        if unchanged and not (previous / "service").exists() and (previous / "venv/bin/python").is_file():
            return start(previous, False)
    release = Path(tempfile.mkdtemp(dir=BASE, prefix="release-"))
    try:
        prepare(release, json.loads(raw), checksum)
        installed = deploy(release, previous)
    finally:
        if CURRENT.resolve() != release:
            shutil.rmtree(release, ignore_errors=True)
    if previous:
        shutil.rmtree(previous, ignore_errors=True)
    return installed


if __name__ == "__main__":
    try:
        print(main())
    except OSError:
        sys.exit(23)
