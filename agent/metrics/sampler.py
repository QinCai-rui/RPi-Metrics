"""Single-worker, in-memory metrics sampling."""

import copy
import logging
import math
import threading
import time
from collections import deque
from datetime import datetime, timezone

import psutil

from agent.metrics.cpu import CPUCollector
from agent.metrics.disk import collect_disk
from agent.metrics.memory import collect_memory
from agent.metrics.network import NetworkCollector
from agent.metrics.system import collect_system
from agent.metrics.temperature import collect_temperature

logger = logging.getLogger(__name__)

DEFAULT_INTERVALS = {
    "cpu": (30, 1), "memory": (30, 1), "network": (30, 1),
    "disk": (60, 15), "temperature": (60, 15), "system": (120, 120),
}


class CollectorTiming:
    """Back off only on sustained *collector CPU time*, not scheduler or I/O delays."""

    def __init__(self):
        self.wall_ms = self.cpu_ms = self.actual_interval = None
        self.over_budget = 0
        self.throttled_until = 0

    def observe(self, now, wall, cpu, live_interval, active):
        self.wall_ms, self.cpu_ms = round(wall * 1000, 2), round(cpu * 1000, 2)
        if not active:
            self.over_budget = 0
        elif cpu > 0.02 * live_interval:
            self.over_budget += 1
            if self.over_budget >= 3 or self.throttled_until > now:
                self.throttled_until = now + 60
        else:
            self.over_budget = 0

    def throttled(self, now, active):
        return active and now < self.throttled_until


class RateCalculator:
    def __init__(self, fields):
        self.fields = fields
        self.previous = {}

    def update(self, devices, now):
        if devices is None:
            self.previous = {}
            return
        previous = self.previous
        self.previous = {}
        for name, counters in devices.items():
            old = previous.get(name)
            for counter, rate in self.fields.items():
                value = counters.get(counter)
                result = None
                if old and value is not None and old[1].get(counter) is not None:
                    elapsed = now - old[0]
                    difference = value - old[1][counter]
                    if elapsed > 0 and difference >= 0:
                        result = difference / elapsed
                counters[rate] = result
            self.previous[name] = (now, {field: counters.get(field) for field in self.fields})


class MetricsSampler:
    def __init__(self, intervals=None, history_size=0, collectors=None, clock=time.monotonic):
        self.intervals = dict(DEFAULT_INTERVALS if intervals is None else intervals)
        if any(len(pair) != 2 or any(not math.isfinite(v) or v <= 0 for v in pair)
               for pair in self.intervals.values()):
            raise ValueError("sampling intervals must be positive finite idle/active pairs")
        if history_size < 0:
            raise ValueError("history_size cannot be negative")
        self.collectors = collectors if collectors is not None else {
            "cpu": CPUCollector(), "memory": collect_memory, "network": NetworkCollector(),
            "disk": collect_disk, "temperature": collect_temperature, "system": collect_system,
        }
        if set(self.collectors) != set(self.intervals):
            raise ValueError("intervals and collectors must have matching names")
        self.clock = clock
        self._condition = threading.Condition()
        self._active = False
        self._active_until = 0
        self._stopping = False
        self._thread = None
        self._data = {name: None for name in self.collectors}
        self._times = {name: None for name in self.collectors}
        self._monotonic_times = {name: None for name in self.collectors}
        self._history = deque(maxlen=history_size)
        self._timings = {name: CollectorTiming() for name in self.collectors}
        self._process = psutil.Process()
        self._resources = {}
        self._resource_base = (clock(), time.process_time())
        self._rates = {
            "network": RateCalculator({"bytes_sent": "upload_bytes_per_second",
                                       "bytes_received": "download_bytes_per_second"}),
            "disk": RateCalculator({"read_bytes": "read_bytes_per_second",
                                    "write_bytes": "write_bytes_per_second"}),
        }

    def start(self):
        with self._condition:
            if self._thread is not None:
                raise RuntimeError("sampler already started")
            self._stopping = False
            self._thread = threading.Thread(target=self._run, name="metrics-sampler", daemon=True)
            self._thread.start()

    def stop(self):
        with self._condition:
            thread = self._thread
            if thread is None:
                return
            self._stopping = True
            self._condition.notify_all()
        thread.join()
        with self._condition:
            self._thread = None

    def set_active(self, active):
        with self._condition:
            self._active = bool(active)
            self._condition.notify_all()

    def keep_active(self, seconds):
        with self._condition:
            now = self.clock()
            was_active = self._active or now < self._active_until
            self._active_until = now + seconds
            if not was_active:
                self._condition.notify_all()

    def _interval(self, name, now, active):
        idle, live = self.intervals[name]
        if self._timings[name].throttled(now, active):
            return max(live, min(idle, live * 5))
        return live if active else idle

    def snapshot(self):
        with self._condition:
            now = self.clock()
            active = self._active or now < self._active_until
            result = dict(self._data)
            result["timestamp"] = max((t for t in self._times.values() if t), default=None)
            result["freshness"] = {
                name: {"sampled_at": self._times[name],
                       "age_seconds": max(0, now - sampled) if sampled is not None else None,
                       "interval_seconds": self._interval(name, now, active),
                       "actual_interval_seconds": self._timings[name].actual_interval,
                       "wall_ms": self._timings[name].wall_ms,
                       "cpu_ms": self._timings[name].cpu_ms,
                       "throttle_reason": "Collector exceeds its live CPU budget" if
                           self._timings[name].throttled(now, active) and self.intervals[name][1] < self.intervals[name][0]
                           else None}
                for name, sampled in self._monotonic_times.items()
            }
            result["sampling"] = {"mode": "live" if active else "idle", **self._resources}
        # Published collector results are never mutated; copy outside the scheduler lock.
        return copy.deepcopy(result)

    def _measure_resources(self, now):
        elapsed = now - self._resource_base[0]
        if elapsed < 30 and self._resources:
            return
        cpu = time.process_time()
        try:
            rss = self._process.memory_info().rss
        except psutil.Error:
            rss = None
        usage = round(100 * (cpu - self._resource_base[1]) / elapsed, 3) if elapsed >= 30 else None
        self._resources = {"process_cpu_percent": usage, "process_rss_bytes": rss}
        if elapsed >= 30:
            self._resource_base = (now, cpu)

    def history(self):
        with self._condition:
            return copy.deepcopy(list(self._history))

    def _run(self):
        # The previous attempted time also prevents a failing collector from spinning.
        attempted = {name: None for name in self.collectors}
        while True:
            with self._condition:
                if self._stopping:
                    return
                now = self.clock()
                active = self._active or now < self._active_until
                self._measure_resources(now)
                due = [name for name, last in attempted.items()
                       if last is None or now >= last + self._interval(name, now, active)]
                if not due:
                    delay = min(last + self._interval(name, now, active) - now
                                for name, last in attempted.items())
                    self._condition.wait(timeout=max(0, min(delay, 30, self._active_until - now if active and not self._active else 30)))
                    continue
            for name in due:
                with self._condition:
                    if self._stopping:
                        return
                started, cpu_start = self.clock(), time.thread_time()
                try:
                    value = self.collectors[name]()
                    sampled = self.clock()
                    if name == "network":
                        self._rates[name].update(value.get("interfaces") if value else None, sampled)
                    elif name == "disk":
                        self._rates[name].update(value.get("io") if value else None, sampled)
                except Exception:
                    logger.warning("Metrics collector %s failed", name, exc_info=True)
                    value = None
                    sampled = self.clock()
                    if name in self._rates:
                        self._rates[name].update(None, sampled)
                stamp = datetime.now(timezone.utc).isoformat()
                with self._condition:
                    self._data[name] = value
                    self._times[name] = stamp
                    previous = self._monotonic_times[name]
                    self._timings[name].actual_interval = sampled - previous if previous is not None else None
                    self._monotonic_times[name] = sampled
                    attempted[name] = sampled
                    self._timings[name].observe(sampled, sampled - started, time.thread_time() - cpu_start,
                                                self.intervals[name][1], active)
                    if self._history.maxlen:
                        self._history.append({"collector": name, "timestamp": stamp, "value": value})
