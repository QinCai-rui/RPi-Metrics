from types import SimpleNamespace

import pytest

from agent.metrics import disk


@pytest.mark.parametrize("physical", [False, True])
def test_root_fallback_excludes_virtual_mounts_and_overlay_paths(monkeypatch, physical):
    root = SimpleNamespace(device="overlay", mountpoint="/", fstype="overlay", opts="lowerdir=/private")
    home = SimpleNamespace(device="/dev/test", mountpoint="/home", fstype="btrfs", opts="rw")
    mounts = [root, SimpleNamespace(mountpoint="/proc")]
    monkeypatch.setattr(disk.psutil, "disk_partitions", lambda all: mounts if all else [home] if physical else [])
    monkeypatch.setattr(disk.psutil, "disk_io_counters", lambda **kwargs: None)
    monkeypatch.setattr(disk.psutil, "disk_usage", lambda path: SimpleNamespace(total=100, used=40, free=60, percent=40))
    filesystems = disk.collect_disk()["filesystems"]
    assert [fs["mountpoint"] for fs in filesystems] == (["/home", "/"] if physical else ["/"])
    assert filesystems[-1]["mount_options"] is None
    assert filesystems[-1]["usage_percent"] == 40
