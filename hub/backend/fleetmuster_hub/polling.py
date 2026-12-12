import asyncio
import json
import logging
import random
import sqlite3
import threading
import time

import httpx

from .history import observations, save_batch
from .metrics import prepare_snapshot

logger = logging.getLogger(__name__)


def agent_client(settings):
    return httpx.AsyncClient(base_url=settings.agent_url, timeout=4, trust_env=False)


class Poller:
    def __init__(self, settings, db, host):
        self.settings, self.db, self.host_id = settings, db, host["id"]
        self.loop = asyncio.get_running_loop()
        self.wake = asyncio.Event()
        self.stop = asyncio.Event()
        self.lock = threading.Lock()
        self.active_until = 0
        saved = json.loads(host["snapshot"]) if host["snapshot"] else {}
        self.cache = (host["last_contact"], bool(host["online"]), saved, None)
        self.previous = saved
        self.pending = []

    def view(self, host_id):
        if host_id != self.host_id or not self.settings.activity_token:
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
            async with agent_client(self.settings) as client:
                while not self.stop.is_set():
                    self.wake.clear()
                    started = time.monotonic()
                    try:
                        active = started < self.active_until
                        token = self.settings.activity_token
                        headers = {"X-Fleetmuster-Activity": token} if active and token else {}
                        response = await client.get("/api/v1/metrics", headers=headers)
                        response.raise_for_status()
                        snapshot = prepare_snapshot(response.json())
                        now = time.time()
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
                            logger.exception("Could not save local metrics")
                        failures = min(failures + 1, 10)
                    except (httpx.HTTPError, ValueError, TypeError, AttributeError, OverflowError) as exc:
                        if not failures:
                            logger.warning("Could not refresh local metrics: %s", type(exc).__name__)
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

                    jitter = random.uniform(0.8, 1.2)
                    while not self.stop.is_set():
                        now = time.monotonic()
                        if failures:
                            # Opening a dashboard must not reset outage backoff.
                            due = started + min(300, self.settings.active_poll * 2 ** (failures - 1) * jitter)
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
