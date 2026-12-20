import asyncio

import asyncssh
import pytest
from cryptography.fernet import Fernet

from fleetmuster_hub import ssh


def test_keys_and_encryption(tmp_path, monkeypatch):
    monkeypatch.delenv("FLEETMUSTER_MASTER_KEY", raising=False)
    private, public = ssh.make_key(None)
    assert public.startswith("ssh-ed25519 ")
    assert ssh.make_key(private)[1] == public
    with pytest.raises(ssh.RemoteError, match="unencrypted"):
        ssh.make_key(public)

    encrypted = ssh.seal(tmp_path, private)
    key_file = tmp_path / "master.key"
    assert key_file.stat().st_mode & 0o777 == 0o600
    assert private not in encrypted
    assert ssh.unseal(tmp_path, encrypted) == private
    key_file.chmod(0o644)
    with pytest.raises(ssh.RemoteError, match="0600"):
        ssh.unseal(tmp_path, encrypted)
    key_file.unlink()
    with pytest.raises(ssh.RemoteError, match="restore"):
        ssh.unseal(tmp_path, encrypted)
    assert not key_file.exists()

    monkeypatch.setenv("FLEETMUSTER_MASTER_KEY", Fernet.generate_key().decode())
    with pytest.raises(ssh.RemoteError, match="decrypt"):
        ssh.unseal(tmp_path, encrypted)
    assert ssh.unseal(tmp_path, ssh.seal(tmp_path, private)) == private
    assert not key_file.exists()


def test_pem_import_and_minimum_rsa_size():
    key = asyncssh.generate_private_key("ssh-rsa", key_size=2048)
    _, public = ssh.make_key(key.export_private_key("pkcs1-pem").decode())
    assert public == key.export_public_key().decode().strip()
    weak = asyncssh.generate_private_key("ssh-rsa", key_size=1024)
    with pytest.raises(ssh.RemoteError, match="2048"):
        ssh.make_key(weak.export_private_key().decode())


def test_pinned_ssh_tunnel(monkeypatch):
    private, public = ssh.make_key(None)
    host_key = asyncssh.generate_private_key("ssh-ed25519")
    logins, messages = [], []
    stall = asyncio.Event()

    async def agent(reader, writer):
        request = await reader.readuntil(b"\r\n\r\n")
        messages.append(request)
        if b"GET /slow " in request:
            await stall.wait()
        else:
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
        writer.close()

    class Server(asyncssh.SSHServer):
        def begin_auth(self, username):
            logins.append(username)
            return True

        def public_key_auth_supported(self):
            return True

        def validate_public_key(self, username, key):
            return key == asyncssh.import_public_key(public)

        def connection_requested(self, dest_host, dest_port, orig_host, orig_port):
            assert (dest_host, dest_port) == ("127.0.0.1", 7070)
            return agent

    async def exercise():
        async with await asyncssh.listen("127.0.0.1", 0, server_factory=Server,
                                         server_host_keys=[host_key]) as server:
            config = {"address": "127.0.0.1", "port": server.get_port(), "username": "monitor"}
            pin = await ssh.probe(config)
            assert pin == host_key.get_fingerprint()
            with pytest.raises(ssh.RemoteError, match="fingerprint"):
                await ssh.connect(dict(config, fingerprint="SHA256:untrusted"), private)
            assert not logins
            config["fingerprint"] = pin
            with pytest.raises(ssh.RemoteError, match="authentication"):
                await ssh.connect(config, ssh.make_key(None)[0])
            logins.clear()

            async with ssh.RemoteClient(config, private) as client:
                for _ in range(2):
                    response = await client.get("/api/v1/metrics", {"X-Fleetmuster-Activity": "token"})
                    response.raise_for_status()
                    assert response.json() == {}
                assert logins == ["monitor"]
                assert len(messages) == 2
                assert b"X-Fleetmuster-Activity: token" in messages[0]
                client.connection.abort()
                await client.connection.wait_closed()
                assert (await client.get("/health")).status_code == 200
                assert logins == ["monitor", "monitor"]
                with monkeypatch.context() as patch:
                    patch.setattr(ssh, "METRICS_TIMEOUT", 0.1)
                    with pytest.raises(ssh.RemoteError, match="timed out"):
                        await client.get("/slow")
                stall.set()
                assert (await client.get("/health")).status_code == 200
                assert len(logins) == 3
                monkeypatch.setattr(ssh, "MAX_RESPONSE", 20)
                with pytest.raises(ssh.RemoteError, match="limit"):
                    await client.get("/health")

    asyncio.run(exercise())
