"""Key custody, host identity checks and the fixed loopback metrics tunnel."""

import asyncio
import hmac
import os
import stat
from contextlib import contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile

import asyncssh
import h11
import httpx
from cryptography.fernet import Fernet, InvalidToken

SSH_TIMEOUT = 10
METRICS_TIMEOUT = 6
MAX_RESPONSE = 4 * 1024 * 1024
AGENT_URL = "http://127.0.0.1:7070"


class RemoteError(ValueError):
    """An actionable message safe to display to the hub administrator."""


def _vault(directory: Path, *, create: bool):
    configured = os.environ.get("FLEETMUSTER_MASTER_KEY")
    path = directory / "master.key"
    try:
        if configured:
            return Fernet(configured)
        if create and not path.exists():
            # Publish a complete, owner-only key without replacing a concurrent writer's.
            with NamedTemporaryFile(dir=directory) as temp:
                temp.write(Fernet.generate_key())
                temp.flush()
                os.fsync(temp.fileno())
                try:
                    os.link(temp.name, path)
                except FileExistsError:
                    pass
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as f:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
                raise RemoteError("master.key must be a private file owned by the hub user (mode 0600).")
            return Fernet(f.read(128).strip())
    except RemoteError:
        raise
    except (OSError, ValueError):
        raise RemoteError("Check FLEETMUSTER_MASTER_KEY or restore the hub's master.key file.") from None


def seal(directory: Path, value: str) -> str:
    return _vault(directory, create=True).encrypt(value.encode()).decode()


def unseal(directory: Path, value: str) -> str:
    try:
        return _vault(directory, create=False).decrypt(value.encode()).decode()
    except InvalidToken:
        raise RemoteError("Cannot decrypt credentials. Restore the original hub master key.") from None


def make_key(private_key: str | None) -> tuple[str, str]:
    try:
        key = (asyncssh.generate_private_key("ssh-ed25519") if private_key is None
               else asyncssh.import_private_key(private_key.strip() + "\n"))
        algorithm = key.get_algorithm()
        if algorithm.startswith("sk-") or algorithm == "ssh-dss":
            raise RemoteError("Use a software Ed25519, ECDSA or RSA key for unattended SSH.")
        if algorithm == "ssh-rsa" and key.pyca_key.key_size < 2048:
            raise RemoteError("Use RSA keys of at least 2048 bits.")
        key.set_comment(None)
        return key.export_private_key().decode(), key.export_public_key().decode().strip()
    except RemoteError:
        raise
    except (ValueError, TypeError, asyncssh.Error):
        raise RemoteError("Provide an unencrypted OpenSSH or PEM private key.") from None


@contextmanager
def _ssh_errors():
    try:
        yield
    except RemoteError:
        raise
    except asyncssh.HostKeyNotVerifiable:
        raise RemoteError("SSH fingerprint mismatch. Verify the new key with the host owner before reconnecting.") from None
    except asyncssh.PermissionDenied:
        raise RemoteError("SSH authentication failed. Check the account and its authorized_keys.") from None
    except asyncssh.ChannelOpenError:
        raise RemoteError("Check that the agent listens on 127.0.0.1:7070 and SSH allows TCP forwarding.") from None
    except TimeoutError:
        raise RemoteError("SSH request timed out. Check host availability and the SSH port.") from None
    except (asyncssh.Error, OSError, EOFError, ValueError):
        raise RemoteError("SSH connection failed. Check the host address, port and SSH server.") from None


async def probe(config: dict) -> str:
    """Stop after key exchange. Never send a username or offer a credential."""
    with _ssh_errors():
        async with asyncio.timeout(SSH_TIMEOUT):
            options = asyncssh.SSHClientConnectionOptions(config=None, client_keys=None, agent_path=None)
            key = await asyncssh.get_server_host_key(
                config["address"], config["port"], config=None, options=options,
            )
            if not key:
                raise RemoteError("SSH server did not present a host key.")
            return key.get_fingerprint()


class _PinnedClient(asyncssh.SSHClient):
    def __init__(self, fingerprint):
        self.fingerprint = fingerprint

    def validate_host_public_key(self, host, addr, port, key):
        return hmac.compare_digest(key.get_fingerprint(), self.fingerprint)


async def connect(config: dict, private_key: str) -> asyncssh.SSHClientConnection:
    with _ssh_errors():
        async with asyncio.timeout(SSH_TIMEOUT):
            # Imported RSA keys can take significant CPU time to validate.
            client_key = await asyncio.to_thread(asyncssh.import_private_key, private_key)
            # Empty trust lists force validation through the pin callback. None
            # would disable validation, and an empty tuple loads ~/.ssh/known_hosts.
            return await asyncssh.connect(
                config["address"], config["port"], username=config["username"],
                config=None, known_hosts=([], [], []), x509_trusted_certs=None,
                client_factory=lambda: _PinnedClient(config["fingerprint"]),
                client_keys=[client_key], agent_path=None,
                preferred_auth="publickey", gss_host=None, agent_forwarding=False,
                keepalive_interval=20, keepalive_count_max=2,
            )


async def _get(connection, path, headers):
    """One HTTP exchange per direct-tcpip channel, with no hub-side listener."""
    request = httpx.Request("GET", AGENT_URL + path, headers=headers)
    protocol = h11.Connection(h11.CLIENT)
    message = protocol.send(h11.Request(method="GET", target=request.url.raw_path,
                                        headers=request.headers.raw))
    reader, writer = await connection.open_connection("127.0.0.1", 7070)
    try:
        writer.write(message + protocol.send(h11.EndOfMessage()))
        status, body, received = None, bytearray(), 0
        while True:
            event = protocol.next_event()
            if event is h11.NEED_DATA:
                data = await reader.read(65536)
                received += len(data)
                if received > MAX_RESPONSE:
                    raise RemoteError("Agent response exceeds the 4 MiB limit.")
                protocol.receive_data(data)
            elif isinstance(event, h11.Response):
                status = event.status_code
            elif isinstance(event, h11.Data):
                body.extend(event.data)
            elif isinstance(event, h11.EndOfMessage):
                return httpx.Response(status, content=bytes(body), request=request)
            elif not isinstance(event, h11.InformationalResponse) or event.status_code == 101:
                raise RemoteError("Unexpected HTTP response from the agent.")
    finally:
        writer.close()


class RemoteClient:
    def __init__(self, config: dict, private_key: str):
        self.config = config
        self.private_key = private_key
        self.connection = None

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        if self.connection:
            self.connection.close()
            try:
                async with asyncio.timeout(2):
                    await self.connection.wait_closed()
            except TimeoutError:
                self.connection.abort()

    async def get(self, path, headers=None):
        with _ssh_errors():
            if not self.connection or self.connection.is_closed():
                self.connection = await connect(self.config, self.private_key)
            try:
                async with asyncio.timeout(METRICS_TIMEOUT):
                    return await _get(self.connection, path, headers)
            except h11.ProtocolError:
                raise RemoteError("Invalid HTTP response. Check the agent on port 7070.") from None
            except (TimeoutError, OSError, asyncssh.ConnectionLost):
                self.connection.abort()
                self.connection = None
                raise
