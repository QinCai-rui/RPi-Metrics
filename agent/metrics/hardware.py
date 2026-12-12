"""Best-effort Linux hardware identity, cached for the lifetime of the agent."""

from functools import lru_cache
from pathlib import Path
import platform

DMI = Path("/sys/class/dmi/id")
DEVICE_TREE = Path("/proc/device-tree")
PCI = Path("/sys/bus/pci/devices")
DRM = Path("/sys/class/drm")
CPU_INFO = Path("/proc/cpuinfo")
ARM_PARTS = {
    "0xb76": "ARM1176JZF-S", "0xc07": "Cortex-A7", "0xd03": "Cortex-A53",
    "0xd05": "Cortex-A55", "0xd07": "Cortex-A57", "0xd08": "Cortex-A72", "0xd0b": "Cortex-A76",
}
PCI_IDS = (Path("/usr/share/hwdata/pci.ids"), Path("/usr/share/misc/pci.ids"), Path("/usr/share/pci.ids"))


def read(path):
    try:
        with path.open("rb") as stream:
            value = stream.read(4096).decode(errors="replace").strip("\0 \n\r\t")
        if value and value.casefold() not in {
            "none", "unknown", "not specified", "to be filled by o.e.m.", "default string", "system product name",
        }:
            return value
    except OSError:
        pass
    return None


def cpu_model():
    fallback = None
    arm_cores = set()
    implementer = None
    try:
        with CPU_INFO.open(encoding="utf-8", errors="replace") as stream:
            for line in stream:
                key, _, value = line.partition(":")
                key, value = key.strip(), value.strip()
                if value and key == "model name" and not value.startswith("ARMv"):
                    return value
                if key == "CPU implementer":
                    implementer = value
                if key == "CPU part" and implementer == "0x41" and value in ARM_PARTS:
                    arm_cores.add(ARM_PARTS[value])
                if value and key in {"model name", "Processor", "cpu model"}:
                    fallback = value
    except OSError:
        pass
    processor = platform.processor()
    return " / ".join(sorted(arm_cores)) or fallback or (processor if processor != platform.machine() else None)

def pci_names(ids):
    vendors, devices = {}, {}
    for path in PCI_IDS if ids else ():
        try:
            with path.open(encoding="utf-8", errors="replace") as lines:
                vendor = None
                for line in lines:
                    if line.startswith("C "):
                        break
                    if line and line[0] not in "\t#\n":
                        vendor, _, label = line.strip().partition(" ")
                        if vendor in ids:
                            vendors[vendor] = label.strip()
                    elif vendor in ids and line.startswith("\t") and not line.startswith("\t\t"):
                        device, _, label = line.strip().partition(" ")
                        if device in ids[vendor]:
                            devices[vendor, device] = label.strip()
            break
        except OSError:
            continue
    return vendors, devices


def driver(path):
    try:
        return (path / "driver").readlink().name
    except OSError:
        return None


def graphics():
    found, ids, seen = [], {}, set()
    for device in sorted(PCI.glob("*")):
        if not (read(device / "class") or "").startswith("0x03"):
            continue
        vendor = (read(device / "vendor") or "").removeprefix("0x")
        model = (read(device / "device") or "").removeprefix("0x")
        ids.setdefault(vendor, set()).add(model)
        seen.add(device.resolve())
        found.append({"bus": device.name, "vendor_id": vendor or None, "device_id": model or None,
                      "driver": driver(device), "model": None})
    vendors, devices = pci_names(ids)
    for gpu in found:
        gpu["manufacturer"] = vendors.get(gpu["vendor_id"])
        gpu["model"] = devices.get((gpu["vendor_id"], gpu["device_id"]))
    nodes = sorted(DRM.glob("card[0-9]*")) + sorted(DRM.glob("renderD[0-9]*"))
    for card in nodes:
        if "-" in card.name or not (card / "device").exists():
            continue
        device = (card / "device").resolve()
        if device in seen:
            continue
        seen.add(device)
        compatible = (read(device / "of_node/compatible") or "").split("\0")[0]
        maker, _, model = compatible.partition(",") if "," in compatible else (None, "", compatible)
        found.append({"bus": card.name, "manufacturer": maker, "model": model or None, "driver": driver(device)})
    return found


@lru_cache(maxsize=1)
def identify_hardware():
    tree_model = read(DEVICE_TREE / "model")
    compatible = (read(DEVICE_TREE / "compatible") or "").split("\0")[0]
    return {
        "cpu_model": cpu_model(),
        "manufacturer": read(DMI / "sys_vendor") or (compatible.split(",")[0] if "," in compatible else None),
        "model": read(DMI / "product_name") or tree_model,
        "gpus": graphics(),
    }
