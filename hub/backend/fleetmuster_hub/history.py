"""Durable history. Live snapshots never go directly into SQLite."""

import json
from collections import defaultdict
from dataclasses import dataclass
from math import floor

from .metrics import COLLECTORS, number, readings, sample_time

DAY = 86400
HOUR = 3600
MAX_SAMPLE_AGE = 150
MAX_SPAN = 150  # Never fill an outage; ordinary 60 s observations can jitter.


def bucket_at(when, resolution):
    return floor(when / resolution) * resolution


def cpu_average(previous, current):
    if not isinstance(previous, dict) or not isinstance(current, dict) or previous.keys() != current.keys():
        return None
    deltas = {}
    for name, value in current.items():
        a, b = number(value), number(previous[name])
        if a is None or b is None or a < b:
            return None
        deltas[name] = a - b
    total = sum(deltas.values()) - deltas.get("guest", 0) - deltas.get("guest_nice", 0)
    idle = deltas.get("idle", 0) + deltas.get("iowait", 0)
    return max(0, min(100, 100 * (total - idle) / total)) if total > 0 else None


def network_averages(previous, current, span):
    def eligible(snapshot):
        return {name: row for name, row in (snapshot.get("interfaces") or {}).items()
                if row.get("type") not in {"loopback", "virtual"}}

    old, new = eligible(previous), eligible(current)
    values = {}
    for direction, counter in (("upload", "bytes_sent"), ("download", "bytes_received")):
        rates = []
        if span and old.keys() == new.keys():
            for name, row in new.items():
                a, b = number(old[name].get(counter)), number(row.get(counter))
                if a is None or b is None or b < a:
                    rates.clear()
                    break
                rates.append((b - a) / span)
        values[f"{direction}_bytes_per_second"] = sum(rates) if rates else None
    return values


def observations(previous, snapshot, now):
    """Read cumulative counters against the previous durable observation, never a live frame."""
    restarted = (previous.get("system") or {}).get("boot_time") != (snapshot.get("system") or {}).get("boot_time")
    for collector in COLLECTORS:
        meta = snapshot["freshness"][collector]
        end = sample_time(meta["sampled_at"])
        start = sample_time(previous.get("freshness", {}).get(collector, {}).get("sampled_at"))
        if end is None or end == start or not now - MAX_SAMPLE_AGE <= end <= now + 5:
            continue
        span = end - start if start is not None and 0 < end - start <= MAX_SPAN and not restarted else 0
        current, old = snapshot.get(collector), previous.get(collector)
        values = readings(collector, current)
        if collector == "cpu" and current and "cpu_times" in current:
            values["cpu_percent"] = cpu_average((old or {}).get("cpu_times"), current["cpu_times"]) if span else None
        elif collector == "network" and current:
            interface_rows = (current.get("interfaces") or {}).values()
            if all("bytes_sent" in row for row in interface_rows):
                values = network_averages(old or {}, current, span)
        if values:
            yield collector, end, {key: number(value) for key, value in values.items()}, span if old is not None else 0


@dataclass
class Bucket:
    weighted: float = 0
    coverage: float = 0
    low: float | None = None
    high: float | None = None
    last: float | None = None
    # The old hourly data only has sums/counts, not durations or extrema.
    legacy_total: float = 0
    legacy_count: int = 0

    def add(self, value, span, low=None, high=None):
        self.weighted += value * span
        self.coverage += span
        self.low = min(self.low, low if low is not None else value) if self.low is not None else (low if low is not None else value)
        self.high = max(self.high, high if high is not None else value) if self.high is not None else (high if high is not None else value)
        self.last = value

    def point(self, when):
        if self.last is None and self.legacy_count:
            return [when, self.legacy_total / self.legacy_count, None, None, None]
        point = [when, self.weighted / self.coverage if self.coverage else self.last,
                 self.low, self.high, self.coverage]
        # A mid-hour upgrade leaves two averages with incompatible weights.
        if self.legacy_count:
            point.append(self.legacy_total / self.legacy_count)
        return point


def slices(end, span, resolution, start, stop):
    """Split [end-span, end) by wall-time buckets and clip to the chosen range."""
    if span <= 0:
        if start <= end < stop:
            yield bucket_at(end, resolution), 0
        return
    lo, hi = max(end - span, start), min(end, stop)
    while lo < hi:
        at = bucket_at(lo, resolution)
        edge = min(hi, at + resolution)
        yield at, edge - lo
        lo = edge


def add_reading(buckets, end, span, resolution, start, stop, value):
    # A missing observation marks its endpoint, not coverage for the missing interval.
    for at, weight in slices(end, span if value is not None else 0, resolution, start, stop):
        slot = buckets[at]
        if value is not None:
            slot.add(value, weight)


def save_batch(db, host_id, pending, now, *, prune=False):
    with db.connect(write=True) as connection:
        hourly = defaultdict(lambda: defaultdict(Bucket))
        for _, _, observations_ in pending:
            for collector, end, values, span in observations_:
                result = connection.execute(
                    """INSERT OR IGNORE INTO metric_samples(host_id, collector, sampled_at, values_json, span_seconds)
                    VALUES (?, ?, ?, ?, ?)""", (host_id, collector, end, json.dumps(values), span),
                )
                if result.rowcount:
                    for key, value in values.items():
                        if value is not None and span > 0:
                            add_reading(hourly[key], end, span, HOUR, -float("inf"), float("inf"), value)
        connection.executemany(
            """INSERT INTO metric_weighted_hourly VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(host_id, hour, metric) DO UPDATE SET
                weighted_total = weighted_total + excluded.weighted_total,
                coverage = coverage + excluded.coverage,
                minimum = min(minimum, excluded.minimum), maximum = max(maximum, excluded.maximum)""",
            [(host_id, hour, key, value.weighted, value.coverage, value.low, value.high)
             for key, buckets in hourly.items() for hour, value in buckets.items()],
        )
        if pending:
            snapshot, received, _ = pending[-1]
            hostname = (snapshot.get("system") or {}).get("hostname")
            connection.execute(
                """UPDATE hosts SET last_contact = ?, online = 1, snapshot = ?,
                observed_hostname = coalesce(?, observed_hostname) WHERE id = ?""",
                (received, json.dumps(snapshot, allow_nan=False, separators=(",", ":")),
                 hostname if isinstance(hostname, str) else None, host_id),
            )
        if prune:
            prune_history(connection, now, host_id)


def prune_history(connection, now, only_host=None):
    # Scope by host so retention uses the existing time-oriented indexes.
    hosts = [(only_host,)] if only_host else connection.execute("SELECT id FROM hosts")
    for (host_id,) in hosts:
        connection.execute("DELETE FROM metric_samples WHERE host_id = ? AND sampled_at < ?", (host_id, now - 7 * DAY))
        cutoff = bucket_at(now - 90 * DAY, HOUR)
        for table in ("metric_weighted_hourly", "metric_hourly"):
            connection.execute(f"DELETE FROM {table} WHERE host_id = ? AND hour < ?", (host_id, cutoff))


def history(connection, host, start, end, now, *, after=None, rolling=False):
    duration = end - start
    hourly = duration > 7 * DAY or start < now - 7 * DAY
    resolution = ((6 * HOUR if duration > 14 * DAY else HOUR) if hourly else
                  900 if duration > 2 * DAY else 300 if duration > 8 * HOUR else 60)
    # Historic hourly records cannot be divided; report their true aligned boundaries.
    if rolling or hourly:
        start = bucket_at(start, resolution)
    if hourly and end < now:
        end = min(now, bucket_at(end - 0.000001, resolution) + resolution)
    cursor = host["last_contact"]
    replace = start
    if after is not None and cursor is not None and after <= cursor:
        replace = max(start, bucket_at(after - MAX_SAMPLE_AGE - MAX_SPAN, resolution))
    points = defaultdict(lambda: defaultdict(Bucket))
    if after is None or cursor != after:
        if hourly:
            by_hour = defaultdict(dict)
            for r in connection.execute(
                """SELECT * FROM metric_weighted_hourly WHERE host_id = ? AND hour >= ? AND hour < ?""",
                (host["id"], replace, end),
            ):
                by_hour[r["metric"]][r["hour"]] = r
            legacy = defaultdict(dict)
            for r in connection.execute(
                "SELECT * FROM metric_hourly WHERE host_id = ? AND hour >= ? AND hour < ?", (host["id"], replace, end),
            ):
                legacy[r["metric"]][r["hour"]] = r
            for metric in by_hour.keys() | legacy.keys():
                # At the migration boundary use separate hourly points instead of
                # mixing incompatible averages or dropping the old hours in a 6h bucket.
                mixed = ({bucket_at(hour, resolution) for hour in by_hour[metric]}
                         & {bucket_at(hour, resolution) for hour in legacy[metric]})
                for hour, r in by_hour[metric].items():
                    at = bucket_at(hour, resolution)
                    span = r["coverage"]
                    points[metric][hour if at in mixed else at].add(
                        r["weighted_total"] / span if span else r["minimum"], span, r["minimum"], r["maximum"],
                    )
                for hour, r in legacy[metric].items():
                    at = bucket_at(hour, resolution)
                    slot = points[metric][hour if at in mixed else at]
                    slot.legacy_total += r["total"]
                    slot.legacy_count += r["count"]
        else:
            previous = {}
            for r in connection.execute(
                """SELECT sampled_at, collector, values_json, span_seconds FROM metric_samples
                WHERE host_id = ? AND sampled_at >= ? AND sampled_at <= ? ORDER BY sampled_at""",
                (host["id"], replace - 2 * MAX_SPAN, end + MAX_SPAN),
            ):
                sampled, collector, span = r["sampled_at"], r["collector"], r["span_seconds"]
                if span is None:  # v1 raw readings still have their original timestamps.
                    span = sampled - previous.get(collector, sampled)
                    span = span if 0 < span <= MAX_SPAN else 0
                previous[collector] = sampled
                if sampled < replace or sampled - span >= end:
                    continue
                for key, value in json.loads(r["values_json"]).items():
                    add_reading(points[key], sampled, span, resolution, replace, end, value)
    return {
        "resolution_seconds": resolution, "window_start": start, "window_end": end,
        "cursor": cursor, "replace_from": replace if after is None or cursor != after else None,
        "series": {key: [slot.point(when) for when, slot in sorted(buckets.items())] for key, buckets in points.items()},
    }
