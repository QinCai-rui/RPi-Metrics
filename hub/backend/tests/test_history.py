import sqlite3

import pytest

from fleetmuster_hub.db import Database, MIGRATIONS
from fleetmuster_hub.history import DAY, history, observations, prune_history, save_batch
from fleetmuster_hub.metrics import prepare_snapshot, timestamp

T = 60 * 3600


@pytest.mark.parametrize("root", [[], [{"mountpoint": "/", "usage_percent": 32}]])
def test_disk_summary_and_history_only_use_root(root):
    snapshot = prepare_snapshot({
        "disk": {"filesystems": [{"mountpoint": "/boot", "usage_percent": 98}, *root]},
        "freshness": {"disk": {"sampled_at": timestamp(T)}},
    })
    expected = 32 if root else None
    assert snapshot["summary"]["root_disk_percent"] == expected
    assert list(observations({}, snapshot, T)) == [("disk", T, {"root_disk_percent": expected}, 0)]


def prepared(at, busy=0, idle=0, sent=0, received=0, ram=10, boot=10):
    return prepare_snapshot({
        "cpu": {"cpu_times": {"user": busy, "idle": idle}, "usage_percent": 99},
        "memory": {"ram": {"usage_percent": ram}},
        "network": {"interfaces": {"eth0": {"bytes_sent": sent, "bytes_received": received}}},
        "system": {"boot_time": timestamp(boot)},
        "freshness": {name: {"sampled_at": timestamp(at)} for name in ("cpu", "memory", "network")},
    })


@pytest.fixture
def db(tmp_path):
    db = Database(tmp_path)
    db.migrate()
    with db.connect(write=True) as connection:
        connection.execute("INSERT INTO hosts (id, name, kind) VALUES ('test', 'Pi', 'local')")
    return db


def read(db, start, end, now, **kw):
    with db.connect() as connection:
        host = connection.execute("SELECT * FROM hosts WHERE id = 'test'").fetchone()
        return history(connection, host, start, end, now, **kw)


def test_durable_rates_are_independent_of_live_rates_and_time_weighted(db):
    a = prepared(T, busy=10, idle=10)
    b = prepared(T + 10, busy=20, idle=10, sent=100, received=10, ram=30)
    c = prepared(T + 60, busy=20, idle=60, sent=100, received=1000, ram=60)
    pending = [(b, T + 10, list(observations(a, b, T + 10))), (c, T + 60, list(observations(b, c, T + 60)))]
    save_batch(db, "test", pending, T + 60)
    save_batch(db, "test", pending, T + 60)  # Retried batch doesn't add coverage or bytes twice.
    result = read(db, T, T + 60, T + 61)
    assert result["series"]["cpu_percent"] == [[T, 100 / 6, 0, 100, 60]]
    assert result["series"]["upload_bytes_per_second"] == [[T, 100 / 60, 0, 10, 60]]
    assert result["series"]["ram_percent"] == [[T, 55, 30, 60, 60]]
    clipped = read(db, T + 5, T + 30, T + 61)
    assert clipped["series"]["cpu_percent"] == [[T, 20, 0, 100, 25]]
    with db.connect(write=True) as connection:
        prune_history(connection, T + 8 * DAY)
        assert connection.execute("SELECT count(*) FROM metric_samples").fetchone()[0] == 0
    result = read(db, T, T + 3600, T + 8 * DAY)
    assert result["series"]["cpu_percent"] == [[T, 100 / 6, 0, 100, 60]]
    assert result["resolution_seconds"] == 3600


def test_dedup_reset_outage_and_empty_delta(db):
    a = prepared(T, busy=1, idle=1, sent=10, received=10)
    b = prepared(T + 60, busy=0, idle=0, sent=5, received=10)
    c = prepared(T + 300, busy=2, idle=2, sent=10, received=20)
    save_batch(db, "test", [(b, T + 60, list(observations(a, b, T + 60)))], T + 60)
    initial = read(db, T - 3600, T + 61, T + 61, rolling=True)
    assert initial["series"]["cpu_percent"][0][1] is None
    assert initial["series"]["upload_bytes_per_second"][0][1] is None
    unchanged = read(db, T - 3590, T + 70, T + 70, after=initial["cursor"], rolling=True)
    assert unchanged["replace_from"] is None and unchanged["series"] == {}
    save_batch(db, "test", [(c, T + 300, list(observations(b, c, T + 300)))], T + 300)
    delta = read(db, T - 3400, T + 301, T + 301, after=initial["cursor"], rolling=True)
    assert T - 3400 < delta["replace_from"] <= T
    assert delta["series"]["ram_percent"][-1] == [T + 300, 10, 10, 10, 0]
    assert delta["series"]["cpu_percent"][-1][1] is None


def test_migrate_v1_keeps_users_raw_and_legacy_hourly(tmp_path):
    db = Database(tmp_path)
    with sqlite3.connect(db.path) as conn:
        for sql in MIGRATIONS[0]:
            conn.execute(sql)
        conn.execute("PRAGMA user_version=1")
        conn.execute("INSERT INTO users VALUES (1, 'admin', 'hash', 'admin')")
        conn.execute("INSERT INTO hosts (id, name, kind) VALUES ('test', 'Pi', 'local')")
        for at, value in [(T + 1, 5), (T + 10, 10), (T + 60, 30)]:
            conn.execute("INSERT INTO metric_samples VALUES ('test', 'cpu', ?, ?)", (at, f'{{"cpu_percent":{value}}}'))
        conn.execute("INSERT INTO metric_hourly VALUES ('test', 'cpu_percent', ?, 45, 3)", (T,))
    with sqlite3.connect(db.path) as original, sqlite3.connect(tmp_path / 'backup.sqlite3') as backup:
        original.backup(backup)
    db.migrate()
    db.migrate()
    with db.connect() as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == len(MIGRATIONS)
        assert connection.execute("SELECT username FROM users").fetchone()[0] == "admin"
        assert connection.execute("SELECT count(*) FROM metric_samples").fetchone()[0] == 3
        assert connection.execute("PRAGMA quick_check").fetchone()[0] == "ok"
    assert read(db, T, T + 61, T + 61)["series"]["cpu_percent"] == [[T, 1590 / 59, 5, 30, 59]]
    assert read(db, T, T + 3600, T + 8 * DAY)["series"]["cpu_percent"] == [[T, 15, None, None, None]]


def test_long_range_does_not_mix_or_drop_legacy_neighbour(db):
    with db.connect(write=True) as conn:
        conn.execute("INSERT INTO metric_hourly VALUES ('test', 'cpu_percent', ?, 50, 2)", (T,))
    previous = prepared(T + 3600, busy=1, idle=1)
    current = prepared(T + 3660, busy=4, idle=5)
    save_batch(db, "test", [(current, T + 3660, list(observations(previous, current, T + 3660)))], T + 3660)
    result = read(db, 0, T + 30 * DAY, T + 30 * DAY)
    assert result['resolution_seconds'] == 21600
    old, new = result['series']['cpu_percent']
    assert old == [T, 25, None, None, None]
    assert new[0] == T + 3600 and new[4] == 60

@pytest.mark.parametrize("age", [8, 30])
def test_upgrade_preserves_both_averages_in_the_same_hour(db, age):
    with db.connect(write=True) as conn:
        conn.execute("INSERT INTO metric_hourly VALUES ('test', 'cpu_percent', ?, ?, 58)", (T, 80 * 58))
    before = prepared(T + 3480, busy=10, idle=10)
    after = prepared(T + 3540, busy=11, idle=19)
    save_batch(db, "test", [(after, T + 3540, list(observations(before, after, T + 3540)))], T + 3540)
    result = read(db, T, T + age * DAY, T + age * DAY)
    assert result["series"]["cpu_percent"] == [[T, 10, 10, 10, 60, 80]]


def test_remote_clock_corrections_and_duplicate_samples():
    from fleetmuster_hub.metrics import remote_snapshot, timestamp

    now = 1_800_000_000
    meta = {"sampled_at": timestamp(now + DAY)}
    payload = {"version": "1.1.0", "agent_time": now + DAY + 4,
               "freshness": {"cpu": meta}, "cpu": {"usage_percent": 10}}
    first = remote_snapshot(payload, {}, now)
    assert first["freshness"]["cpu"]["sampled_at"] == timestamp(now - 4)
    meta["age_seconds"] = 9
    second = remote_snapshot(payload, first, now + 6)
    assert list(observations(first, second, now + 6)) == []
    meta.update(sampled_at=timestamp(now - DAY), age_seconds=2)
    current = remote_snapshot(payload, second, now + 60)
    assert current["freshness"]["cpu"]["sampled_at"] == timestamp(now + 58)
    assert list(observations(second, current, now + 60))[0][-1] == 62
    with pytest.raises(ValueError, match="Incompatible"):
        remote_snapshot(dict(payload, version="2.0.0"), current, now + 61)
