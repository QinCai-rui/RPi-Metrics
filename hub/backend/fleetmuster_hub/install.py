"""Only fixed commands cross the SSH exec boundary. Send agent files and secrets on stdin."""

import asyncio
import json
import os
import re
import shlex
from pathlib import Path

import asyncssh

from .ssh import RemoteError

_DETECT = r"""
test "$(uname -s)" = Linux || exit 20
distribution=$(sed -n 's/^PRETTY_NAME=//p' /etc/os-release 2>/dev/null | head -n 1)
echo "${distribution:-Linux}"
uname -m
if [ "$(id -u)" = 0 ]; then echo root
else echo non-root; fi
if systemctl --user show-environment >/dev/null 2>&1; then echo 'systemd user'
elif [ -d /run/systemd/system ]; then echo 'systemd (detached agent)'
elif command -v rc-service >/dev/null; then echo 'OpenRC (detached agent)'
elif command -v sv >/dev/null; then echo 'runit (detached agent)'
else echo 'detached agent'; fi
python3 -I -c 'import platform; print(platform.python_version())' || echo missing
"""

_ERRORS = {
    20: "Only Linux targets are supported.",
    21: "Install Python 3.11 or newer on the target first.",
    22: "Another installation is running. Retry after it finishes.",
    23: "Check ownership and write access to ~/.fleetmuster and available disk space.",
    24: "Cannot create a Python environment. Install Python venv support or uv on the target.",
    25: "Cannot install dependencies. Check PyPI access and wheel support for this architecture.",
    26: "Port 7070 is already in use. Stop the existing listener before installing.",
    27: "Cannot safely stop the previous agent. Check the process under ~/.fleetmuster.",
    28: "Cannot start the systemd user service. Check fleetmuster-agent.service and the user journal.",
    29: "Agent startup failed. Check Python dependencies, port 7070 and the user journal.",
    30: "The update failed and the old agent could not restart. Check ~/.fleetmuster/current.",
    31: "A different fleetmuster-agent.service already exists. Check the user service first.",
}


async def _run(conn, command, payload="", timeout=12):
    try:
        async with asyncio.timeout(timeout):
            process = await conn.create_process(
                command, input=payload.encode(), encoding=None, stderr=asyncssh.DEVNULL,
            )
            try:
                try:
                    await process.stdout.readexactly(4096)
                except asyncio.IncompleteReadError as eof:
                    output = eof.partial.decode()
                else:
                    raise RemoteError("Unexpectedly large response from the SSH account.")
                await process.wait_closed()
                if process.exit_status != 0:
                    raise RemoteError(_ERRORS.get(process.exit_status, "SSH command failed. Check shell access and Python."))
                return output.strip()
            finally:
                process.close()
    except TimeoutError as exc:
        raise RemoteError("SSH operation timed out. Check connectivity and target package downloads.") from exc
    except (asyncssh.Error, OSError, UnicodeError) as exc:
        raise RemoteError("SSH session failed. Check connectivity and shell access.") from exc


async def detect(conn):
    lines = (await _run(conn, "sh -c " + shlex.quote(_DETECT))).splitlines()
    if len(lines) != 5:
        raise RemoteError("Unexpected detection response. Check the SSH account's shell startup output.")
    distribution, architecture, privilege, manager, python = lines
    return dict(distribution=distribution.strip('"'), architecture=architecture,
                privilege=privilege, manager=manager, python=python)


def _bundle(token):
    root = Path(os.environ.get("FLEETMUSTER_AGENT_DIR", Path(__file__).resolve().parents[3] / "agent"))
    files = [root / name for name in ("__init__.py", "main.py", "requirements.txt")]
    files.extend(sorted((root / "metrics").glob("*.py")))
    try:
        sources = {str(path.relative_to(root)): path.read_text() for path in files}
    except OSError as exc:
        raise RemoteError("The hub needs the agent sources. Check FLEETMUSTER_AGENT_DIR.") from exc
    return json.dumps({"files": sources, "token": token}, sort_keys=True)


async def install(conn, token):
    info = await detect(conn)
    if not re.fullmatch(r"3\.\d+\.\d+", info["python"]) or int(info["python"].split(".")[1]) < 11:
        raise RemoteError(_ERRORS[21])
    script = Path(__file__).with_name("_provision.py").read_text()
    version = await _run(conn, "python3 -I -c " + shlex.quote(script), _bundle(token), timeout=540)
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise RemoteError("Agent did not return a valid version after installation.")
    return version
