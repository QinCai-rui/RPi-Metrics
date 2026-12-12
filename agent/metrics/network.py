
import socket
from time import monotonic
from pathlib import Path

import psutil


def classify_interface(name):
    if name == "lo":
        return "loopback"

    path = Path("/sys/class/net") / name

    try:
        if not path.exists():
            return "unknown"

        if path.resolve().is_relative_to("/sys/devices/virtual/net"):
            return "virtual"

        return "physical"
    except OSError:
        return "unknown"


class NetworkCollector:
    def __init__(self):
        self.metadata = {}
        self.metadata_due = 0

    def __call__(self):
        counters = psutil.net_io_counters(pernic=True, nowrap=False)
        if counters is None:
            return {"interfaces": None}
        now = monotonic()
        if now >= self.metadata_due or counters.keys() != self.metadata.keys():
            stats = psutil.net_if_stats()
            addresses = psutil.net_if_addrs()
            self.metadata = {}
            for name in counters:
                info = stats.get(name)
                addrs = addresses.get(name, [])
                self.metadata[name] = {
                    "type": classify_interface(name),
                    "is_up": info.isup if info else None,
                    "mtu_bytes": info.mtu if info else None,
                    "link_speed_mbps": info.speed if info and info.speed > 0 else None,
                    "mac_address": next((addr.address for addr in addrs if addr.family == psutil.AF_LINK), None),
                    "ipv4_addresses": [addr.address for addr in addrs if addr.family == socket.AF_INET],
                    "ipv6_addresses": [addr.address for addr in addrs if addr.family == socket.AF_INET6],
                }
            self.metadata_due = now + 30
        return {"interfaces": {
            name: {
                **self.metadata[name],
                "bytes_sent": io.bytes_sent,
                "bytes_received": io.bytes_recv,
                "packets_sent": io.packets_sent,
                "packets_received": io.packets_recv,
                "errors_in": io.errin,
                "errors_out": io.errout,
                "drops_in": io.dropin,
                "drops_out": io.dropout,
            } for name, io in counters.items()
        }}


collect_network = NetworkCollector()
