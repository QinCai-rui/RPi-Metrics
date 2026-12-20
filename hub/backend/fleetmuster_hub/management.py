"""Admin-only SSH onboarding. Never return private keys or activity tokens."""

import secrets
import sqlite3
from contextlib import contextmanager
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from . import install, ssh
from .auth import Admin, Mutation, granted_host
from .db import audit

management = APIRouter(prefix="/api/v1/admin")


class Name(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=100)


class Key(Name):
    private_key: SecretStr | None = Field(default=None, max_length=32768)


class Target(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    address: str = Field(pattern=r"^[a-zA-Z0-9_:][a-zA-Z0-9_.:-]{0,252}$")
    port: int = Field(ge=1, le=65535)
    username: str = Field(pattern=r"^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$")
    key_id: str = Field(min_length=1, max_length=64)


class Verified(Target):
    fingerprint: str = Field(pattern=r"^SHA256:[A-Za-z0-9+/]{43}$")


class RemoteHost(Verified, Name):
    pass


@management.get("/keys")
def keys(request: Request, admin: Admin):
    with request.app.state.db.connect() as conn:
        return [dict(row) for row in conn.execute("SELECT id, name, public_key FROM ssh_keys ORDER BY name")]


@management.post("/keys", dependencies=[Mutation], status_code=201)
def create_key(request: Request, admin: Admin, data: Key):
    private, public = ssh.make_key(data.private_key.get_secret_value() if data.private_key is not None else None)
    encrypted = ssh.seal(request.app.state.settings.data_dir, private)
    key_id = str(uuid4())
    with request.app.state.db.connect(write=True) as conn:
        conn.execute("INSERT INTO ssh_keys VALUES (?,?,?,?)", (key_id, data.name, public, encrypted))
        audit(conn, "create_key", admin["id"], key_id)
    return dict(id=key_id, name=data.name, public_key=public)


@management.delete("/keys/{key_id}", dependencies=[Mutation], status_code=204)
def delete_key(request: Request, admin: Admin, key_id: str):
    with request.app.state.db.connect(write=True) as conn:
        try:
            if not conn.execute("DELETE FROM ssh_keys WHERE id=?", (key_id,)).rowcount:
                raise HTTPException(404, "Key not found")
        except sqlite3.IntegrityError:
            raise HTTPException(409, "A monitored host still uses this key") from None
        audit(conn, "delete_key", admin["id"], key_id)


@management.post("/probe", dependencies=[Mutation])
async def probe(admin: Admin, target: Target):
    return {"fingerprint": await ssh.probe(target.model_dump())}


async def open_target(state, config):
    with state.db.connect() as conn:
        key = conn.execute("SELECT encrypted_key FROM ssh_keys WHERE id=?", (config["key_id"],)).fetchone()
    if not key:
        raise HTTPException(404, "SSH key not found")
    return await ssh.connect(config, ssh.unseal(state.settings.data_dir, key[0]))


@management.post("/test", dependencies=[Mutation])
async def test_connection(request: Request, admin: Admin, target: Verified):
    async with await open_target(request.app.state, target.model_dump()) as conn:
        return await install.detect(conn)


@contextmanager
def editing(fleet, host_id):
    if host_id in fleet.busy:
        raise HTTPException(409, "Another operation is in progress on this host")
    fleet.busy.add(host_id)
    try:
        yield
    finally:
        fleet.busy.remove(host_id)


def save_target(conn, state, host_id, data):
    encrypted = ssh.seal(state.settings.data_dir, secrets.token_urlsafe(32))
    conn.execute("""INSERT INTO ssh_hosts VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(host_id) DO UPDATE SET address=excluded.address, port=excluded.port,
                 username=excluded.username, fingerprint=excluded.fingerprint, key_id=excluded.key_id,
                 encrypted_token=CASE WHEN fingerprint=excluded.fingerprint THEN encrypted_token
                                      ELSE excluded.encrypted_token END""",
                 (host_id, data.address, data.port, data.username, data.fingerprint, data.key_id, encrypted))


@management.post("/hosts", dependencies=[Mutation], status_code=201)
async def add_host(request: Request, admin: Admin, data: RemoteHost | Name):
    state = request.app.state
    host_id = str(uuid4())
    remote = isinstance(data, RemoteHost)
    with state.db.connect(write=True) as conn:
        try:
            conn.execute("INSERT INTO hosts(id,name,kind) VALUES(?,?,?)",
                         (host_id, data.name, "ssh" if remote else "local"))
            if remote:
                save_target(conn, state, host_id, data)
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Host already configured or SSH key missing") from None
        conn.execute("INSERT INTO host_access VALUES (?,?)", (admin["id"], host_id))
        audit(conn, "add_host", admin["id"], host_id)
    state.poller.start(host_id)
    return {"id": host_id}


@management.put("/hosts/{host_id}", dependencies=[Mutation])
async def update_host(request: Request, admin: Admin, host_id: str, data: RemoteHost | Name):
    state = request.app.state
    with editing(state.poller, host_id):
        with state.db.connect(write=True) as conn:
            host = granted_host(conn, host_id, admin)
            if isinstance(data, RemoteHost):
                if host["kind"] != "ssh":
                    raise HTTPException(409, "Cannot convert a local host into an SSH host")
                try:
                    save_target(conn, state, host_id, data)
                except sqlite3.IntegrityError:
                    raise HTTPException(409, "Address already configured or SSH key missing") from None
            conn.execute("UPDATE hosts SET name=? WHERE id=?", (data.name, host_id))
            audit(conn, "update_host", admin["id"], host_id)
        if isinstance(data, RemoteHost):
            await state.poller.stop(host_id)
            state.poller.start(host_id)
    return {"id": host_id}


@management.delete("/hosts/{host_id}", dependencies=[Mutation], status_code=204)
async def remove_host(request: Request, admin: Admin, host_id: str):
    state = request.app.state
    with editing(state.poller, host_id):
        with state.db.connect(write=True) as conn:
            granted_host(conn, host_id, admin)
            conn.execute("DELETE FROM ssh_hosts WHERE host_id=?", (host_id,))
            conn.execute("DELETE FROM host_access WHERE host_id=?", (host_id,))
            conn.execute("UPDATE hosts SET kind='archived', online=0 WHERE id=?", (host_id,))
            audit(conn, "remove_host", admin["id"], host_id)
        await state.poller.stop(host_id)


@management.post("/hosts/{host_id}/install", dependencies=[Mutation])
async def install_agent(request: Request, admin: Admin, host_id: str):
    state = request.app.state
    with editing(state.poller, host_id):
        with state.db.connect(write=True) as conn:
            granted_host(conn, host_id, admin)
            target = conn.execute("SELECT * FROM ssh_hosts WHERE host_id=?", (host_id,)).fetchone()
            if not target:
                raise HTTPException(409, "Install the local agent from the standalone instructions")
            audit(conn, "install_agent", admin["id"], host_id)
        token = ssh.unseal(state.settings.data_dir, target["encrypted_token"])
        async with await open_target(state, dict(target)) as conn:
            version = await install.install(conn, token)
        await state.poller.stop(host_id)
        state.poller.start(host_id)
        return {"version": version}
