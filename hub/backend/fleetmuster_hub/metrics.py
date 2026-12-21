import math
import re
import time
from datetime import datetime, timezone

COLLECTORS = ("cpu", "memory", "disk", "network", "temperature", "system")


def timestamp(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat() if value is not None else None


def number(value):
    return value if type(value) in (int, float) and math.isfinite(value) else None


def total(rows, field):
    values = [value for row in rows if (value := number(row.get(field))) is not None]
    return sum(values) if values else None


def peak(rows, field):
    return max((value for row in rows if (value := number(row.get(field))) is not None), default=None)


def readings(collector, value):
    """Numeric readings shared by history and guest metrics, without host identifiers."""
    value = value or {}
    if collector == "cpu":
        return {"cpu_percent": value.get("usage_percent")}
    if collector == "memory":
        return {f"{name}_percent": (value.get(name) or {}).get("usage_percent")
                for name in ("ram", "swap")}
    if collector == "disk":
        root = next((fs for fs in value.get("filesystems") or [] if fs.get("mountpoint") == "/"), {})
        # Historical disk_percent samples measured the fullest mount.
        return {"root_disk_percent": number(root.get("usage_percent"))}
    if collector == "network":
        interfaces = [row for row in (value.get("interfaces") or {}).values()
                      if row.get("type") not in {"loopback", "virtual"}]
        return {f"{direction}_bytes_per_second": total(interfaces, f"{direction}_bytes_per_second")
                for direction in ("upload", "download")}
    if collector == "temperature":
        return {"temperature_celsius": peak(
            (row for sensor in value.values() for row in sensor), "current_celsius"
        )}
    return {}


def sample_time(value):
    if not isinstance(value, str):
        return None
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError("Collector timestamp must include its timezone")
    return parsed.timestamp()


def prepare_snapshot(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("freshness"), dict):
        raise ValueError("Agent did not return a metrics snapshot")
    snapshot = {key: payload.get(key) for key in COLLECTORS}
    summary, freshness = {}, {}
    for collector in COLLECTORS:
        value = snapshot[collector]
        meta = payload["freshness"].get(collector, {})
        if (value is not None and not isinstance(value, dict)) or not isinstance(meta, dict):
            raise ValueError("Agent returned an invalid collector snapshot")
        freshness[collector] = {
            "sampled_at": timestamp(sample_time(meta.get("sampled_at"))),
            **{key: number(meta.get(key)) for key in ("interval_seconds", "actual_interval_seconds", "wall_ms", "cpu_ms")},
            "throttle_reason": meta.get("throttle_reason") if isinstance(meta.get("throttle_reason"), str) else None,
        }
        summary.update({key: number(reading) for key, reading in readings(collector, value).items()})
    sampling = payload.get("sampling") or {}
    snapshot.update(freshness=freshness, summary=summary, sampling={
        "mode": "live" if sampling.get("mode") == "live" else "idle",
        "process_cpu_percent": number(sampling.get("process_cpu_percent")),
        "process_rss_bytes": number(sampling.get("process_rss_bytes")),
    })
    return snapshot


def host_info(host, role, poll_interval, now=None):
    now = time.time() if now is None else now
    contacted = host["last_contact"]
    online = bool(host["online"] and contacted is not None and now - contacted <= poll_interval + 10)
    return {
        "id": host["id"], "name": host["name"], "kind": host["kind"],
        "observed_hostname": host["observed_hostname"] if role != "guest" else None,
        "status": "online" if online else "stale" if contacted is not None else "unavailable",
        "last_contact": timestamp(contacted),
    }


def cached_metrics(snapshot, info, role, poll_interval, live_available):
    now = time.time()
    freshness = {}
    for collector in COLLECTORS:
        meta = snapshot.get("freshness", {}).get(collector, {})
        meta = {k: v for k, v in meta.items() if k != "source_time"}
        sampled = sample_time(meta.get("sampled_at"))
        interval = meta.get("interval_seconds")
        age = max(0, now - sampled) if sampled is not None else None
        if age is None or snapshot.get(collector) is None:
            status = "unavailable"
        elif info["status"] != "online" or (interval and age > 2 * interval + poll_interval):
            status = "stale"
        else:
            status = "current"
        freshness[collector] = {**meta, "age_seconds": age, "status": status}
    result = {"host": info, "server_time": now, "freshness": freshness, "summary": snapshot.get("summary", {}), "live_available": live_available}
    if role != "guest":
        result["collectors"] = {name: snapshot.get(name) for name in COLLECTORS}
        result["sampling"] = snapshot.get("sampling", {})
    else:
        for meta in freshness.values():
            for key in ("wall_ms", "cpu_ms", "throttle_reason"):
                meta.pop(key, None)
    return result


def remote_snapshot(payload, previous, now):
    """Put remote readings on the hub timeline, preserving duplicate sample IDs."""
    version = payload.get("version") if isinstance(payload, dict) else None
    if not isinstance(version, str) or not re.fullmatch(r"1\.[0-9]{1,8}\.[0-9]{1,8}", version):
        raise ValueError("Incompatible agent")
    snapshot = prepare_snapshot(payload)
    snapshot["version"] = version
    for name, meta in snapshot["freshness"].items():
        source = meta["sampled_at"]
        if not source:
            continue
        old = previous.get("freshness", {}).get(name, {})
        # Monotonic age survives remote wall-clock corrections. Fall back to
        # the agent's response clock for collectors without a monotonic age.
        age = number(payload["freshness"][name].get("age_seconds"))
        if age is None:
            clock = number(payload.get("agent_time"))
            if clock is None:
                raise ValueError("Missing agent clock")
            age = clock - sample_time(source)
        meta["source_time"] = source
        meta["sampled_at"] = (old["sampled_at"] if source == old.get("source_time")
                              else timestamp(now - max(0, age)))
    return snapshot
