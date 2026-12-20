import asyncio
import json
import logging
import random
import sqlite3
import threading
import time

import httpx

from .history import observations, save_batch
from .metrics import prepare_snapshot, remote_snapshot
from .ssh import RemoteClient, RemoteError, unseal

logger = logging.getLogger(__name__)


def agent_client(settings):
    return httpx.AsyncClient(base_url=settings.agent_url, timeout=4, trust_env=False)


class Poller:
    def __init__(self, settings, db, host):
        self.settings, self.db, self.host_id = settings, db, host["id"]
        self.remote = host["kind"] == "ssh"
        self.token = settings.activity_token
        self.error = None
        self.config = None
        if self.remote:
            self.config = {key: host[key] for key in ("address", "port", "username", "key_id", "fingerprint")}
            try:
                self.token = unseal(settings.data_dir, host["encrypted_token"])
                self.key = unseal(settings.data_dir, host["encrypted_key"])
            except RemoteError as exc:
                self.token = ""
                self.error = str(exc)
        self.loop = asyncio.get_running_loop()
        self.wake = asyncio.Event()
        self.stop = asyncio.Event()
        self.lock = threading.Lock()
        self.active_until = 0
        saved = json.loads(host["snapshot"]) if host["snapshot"] else {}
        self.cache = (host["last_contact"], False, saved, None)
        self.previous = saved
        self.pending = []

    def view(self, host_id):
        if host_id != self.host_id or not self.token:
            return
        with self.lock:
            now = time.monotonic()
            was_idle = now >= self.active_until
            self.active_until = now + 4
        if was_idle:
            self.loop.call_soon_threadsafe(self.wake.set)

    def current(self, host):
        if host["id"] != self.host_id:
            return dict(host), {}
        contacted, online, snapshot, live = self.cache
        hostname = (snapshot.get("system") or {}).get("hostname")
        return dict(host, last_contact=contacted, online=online, live_confirmed=live,
                    observed_hostname=hostname if isinstance(hostname, str) else host["observed_hostname"]), snapshot

    async def flush(self, *, prune=False):
        if not self.pending and not prune:
            return
        await asyncio.to_thread(save_batch, self.db, self.host_id, self.pending, time.time(), prune=prune)
        self.pending.clear()

    async def run(self):
        failures, next_record = 0, 0
        startup = time.monotonic()
        next_prune = startup + 3600
        try:
            if self.error:
                return
            async with (RemoteClient(self.config, self.key) if self.remote else agent_client(self.settings)) as client:
                while not self.stop.is_set():
                    self.wake.clear()
                    started = time.monotonic()
                    try:
                        active = started < self.active_until
                        token = self.token
                        headers = {"X-Fleetmuster-Activity": token} if active and token else {}
                        response = await client.get("/api/v1/metrics", headers=headers)
                        response.raise_for_status()
                        payload = response.json()
                        now = time.time()
                        if self.remote:
                            snapshot = remote_snapshot(payload, self.cache[2], now)
                        else:
                            snapshot = prepare_snapshot(payload)
                            if isinstance(payload.get("version"), str):
                                snapshot["version"] = payload["version"]
                        # Reject non-finite JSON and invalid UTF-8 before publishing to browsers.
                        json.dumps(snapshot, allow_nan=False, ensure_ascii=False).encode()
                        self.error = None
                        live = snapshot["sampling"]["mode"] == "live"
                        self.cache = (now, True, snapshot, live if active else None)
                        if len(self.pending) >= self.settings.batch_size:
                            await self.flush()
                        if started >= next_record:
                            self.pending.append((snapshot, now, list(observations(self.previous, snapshot, now))))
                            self.previous = snapshot
                            if next_record == 0 or len(self.pending) >= self.settings.batch_size:
                                await self.flush()
                            next_record = started + self.settings.idle_poll
                        if started >= next_prune:
                            await self.flush(prune=True)
                            next_prune = started + 3600
                        failures = 0
                    except sqlite3.Error:
                        if not failures:
                            logger.exception("Could not save metrics")
                        failures = min(failures + 1, 10)
                    except (httpx.HTTPError, ValueError, TypeError, AttributeError, OverflowError,
                            OSError, KeyError, RecursionError) as exc:
                        self.error = (str(exc) if isinstance(exc, RemoteError) else
                                      "Agent unreachable" if isinstance(exc, (httpx.HTTPError, OSError)) else
                                      "Invalid or incompatible agent response. Update the agent.")
                        if not failures:
                            logger.warning("Could not refresh host %s: %s", self.host_id, type(exc).__name__)
                        failures = min(failures + 1, 10)
                        contacted, _, snapshot, _ = self.cache
                        self.cache = (contacted, False, snapshot, None)
                        if time.monotonic() >= next_prune:
                            try:
                                await self.flush(prune=True)
                                next_prune = time.monotonic() + 3600
                            except sqlite3.Error:
                                next_prune = time.monotonic() + 60
                                logger.exception("Could not prune metrics history")

                    if failures:
                        delay = self.settings.active_poll * 2 ** (failures - 1)
                        retry_at = time.monotonic() + min(300, delay * random.uniform(0.8, 1.2))
                    while not self.stop.is_set():
                        now = time.monotonic()
                        if failures:
                            # Opening a dashboard must not reset outage backoff.
                            due = retry_at
                        elif now < self.active_until or (live and now < max(startup, self.active_until) + 6):
                            # Read without the token until the agent's five-second lease expires.
                            # Bound the extra polling if another client keeps the agent live.
                            due = min(started + self.settings.active_poll, next_record)
                        else:
                            due = min(started + self.settings.idle_poll, next_record)
                        try:
                            await asyncio.wait_for(self.wake.wait(), max(0, due - now))
                        except TimeoutError:
                            break
                        self.wake.clear()
        finally:
            try:
                await self.flush()
            except sqlite3.Error:
                logger.exception("Could not flush pending history on shutdown")


class Fleet:
    def __init__(self, settings, db):
        self.settings, self.db = settings, db
        self.workers = {}
        self.busy = set()

    def start(self, host_id=None):
        with self.db.connect() as conn:
            rows = conn.execute("""
                SELECT hosts.*, ssh_hosts.*, encrypted_key FROM hosts
                LEFT JOIN ssh_hosts ON hosts.id = host_id
                LEFT JOIN ssh_keys ON key_id = ssh_keys.id
                WHERE kind IN ('local','ssh') AND (? IS NULL OR hosts.id = ?)
            """, (host_id, host_id))
            for row in rows:
                worker = Poller(self.settings, self.db, row)
                self.workers[row["id"]] = worker
                worker.task = asyncio.create_task(worker.run())

    async def stop(self, host_id):
        worker = self.workers.pop(host_id, None)
        if worker:
            worker.stop.set()
            worker.wake.set()
            await worker.task

    async def close(self):
        await asyncio.gather(*(self.stop(key) for key in list(self.workers)))

    def current(self, host):
        worker = self.workers.get(host["id"])
        return worker.current(host) if worker else (dict(host, online=False), {})
