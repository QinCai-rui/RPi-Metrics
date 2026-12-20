import asyncio
import json
from pathlib import Path

import asyncssh
import pytest

from fleetmuster_hub import _provision as target
from fleetmuster_hub import install
from fleetmuster_hub.ssh import RemoteError


def test_install_over_ssh(monkeypatch):
    token = "secret'; echo injected; #"
    host_key = asyncssh.generate_private_key("ssh-ed25519")
    commands = []
    result = 0

    class Server(asyncssh.SSHServer):
        def begin_auth(self, username):
            return False

    async def handler(process):
        assert token not in process.command
        commands.append(process.command)
        if process.command.startswith("sh "):
            process.stdout.write(b'"Debian"\nx86_64\nnon-root\ndetached agent\n3.12.1\n')
            process.exit(0)
        else:
            payload = json.loads(await process.stdin.read())
            assert payload["token"] == token
            assert "requirements.txt" in payload["files"]
            assert "metrics/cpu.py" in payload["files"]
            assert not any("tests" in name for name in payload["files"])
            process.stdout.write(b"1.1.0\n")
            process.stderr.write(token.encode())
            process.exit(result)

    async def exercise():
        nonlocal result
        monkeypatch.delenv("FLEETMUSTER_AGENT_DIR", raising=False)
        async with await asyncssh.listen("127.0.0.1", 0, server_factory=Server, process_factory=handler,
                                         encoding=None, server_host_keys=[host_key]) as server:
            async with asyncssh.connect("127.0.0.1", server.get_port(), config=None, client_keys=None,
                                        agent_path=None, known_hosts=([host_key.convert_to_public()], [], [])) as conn:
                info = await install.detect(conn)
                assert info["distribution"] == "Debian"
                assert info["privilege"] == "non-root"
                assert await install.install(conn, token) == "1.1.0"
                result = 25
                with pytest.raises(RemoteError, match="dependencies") as error:
                    await install.install(conn, token)
                assert token not in str(error.value)
                assert len(set(commands)) == 2

    asyncio.run(exercise())


@pytest.fixture
def account(tmp_path, monkeypatch):
    monkeypatch.setattr(target, "BASE", tmp_path)
    monkeypatch.setattr(target, "CURRENT", tmp_path / "current")
    monkeypatch.setattr(target, "UNIT", tmp_path / "units" / "fleetmuster-agent.service")
    monkeypatch.setattr(target, "run", lambda *args, **kwargs: False)
    return tmp_path


def test_rollback_failed_start(account, monkeypatch):
    old, new = account / "release-old", account / "release-new"
    for release in (old, new):
        release.mkdir()
    target.CURRENT.symlink_to(old)
    started = []

    def start(release, service):
        started.append(release)
        target.CURRENT.unlink()
        target.CURRENT.symlink_to(release)
        if release == new:
            raise SystemExit(29)

    monkeypatch.setattr(target, "start", start)
    with pytest.raises(SystemExit) as error:
        target.deploy(new, old)
    assert error.value.code == 29
    assert target.CURRENT.resolve() == old
    assert started == [new, old]


def test_reject_unrelated_service_and_pid(account):
    target.UNIT.parent.mkdir()
    target.UNIT.write_text("existing service")
    with pytest.raises(SystemExit) as error:
        target.deploy(account, None)
    assert error.value.code == 31
    assert target.UNIT.read_text() == "existing service"
    (account / "pid").write_text(str(Path("/proc/self").resolve().name))
    assert target.managed_pid(account) is None


def test_venv_without_ensurepip(account, monkeypatch):
    commands = []

    def run(*command, **options):
        commands.append(command)
        return "venv" not in command or "--without-pip" in command

    monkeypatch.setattr(target.shutil, "which", lambda *args, **kwargs: None)
    monkeypatch.setattr(target, "run", run)
    target.prepare(account, {"files": {}, "token": "test"}, "test")
    assert "--without-pip" in commands[1]
    install_cmd, = [cmd for cmd in commands if "install" in cmd]
    assert install_cmd[install_cmd.index("--python") + 1] == account / "venv/bin/python"


def test_deploy_user_service_and_keep_unrelated_files(account, monkeypatch):
    calls = []
    release = account / "release-new"
    release.mkdir()
    (account / "next").write_text("unrelated file")

    def mock_systemctl(*command, **options):
        calls.append(command)
        return True

    monkeypatch.setattr(target, "run", mock_systemctl)
    monkeypatch.setattr(target, "version", lambda release: "1.1.0")
    assert target.deploy(release, None) == "1.1.0"
    assert target.CURRENT.resolve() == release
    assert target.UNIT.read_text() == target.UNIT_TEXT
    assert calls[-1] == ("systemctl", "--user", "start", "fleetmuster-agent.service")
    assert (account / "next").read_text() == "unrelated file"
