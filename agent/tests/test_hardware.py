from agent.metrics import hardware


def test_hardware_falls_back_to_device_tree_and_resolves_pci(tmp_path, monkeypatch):
    for name in ('DMI', 'DEVICE_TREE', 'PCI', 'DRM'):
        path = tmp_path / name
        path.mkdir()
        monkeypatch.setattr(hardware, name, path)
    (hardware.DMI / 'sys_vendor').write_text('To Be Filled By O.E.M.')
    (hardware.DEVICE_TREE / 'model').write_bytes(b'Raspberry Pi test model\0')
    (hardware.DEVICE_TREE / 'compatible').write_bytes(b'raspberrypi,test\0brcm,test\0')
    monkeypatch.setattr(hardware, 'cpu_model', lambda: 'Example CPU')
    device = hardware.PCI / '0000:00:02.0'
    device.mkdir()
    for name, value in {'class': '0x030000', 'vendor': '0x8086', 'device': '0xabcd'}.items():
        (device / name).write_text(value)
    (device / 'driver').symlink_to('/sys/bus/pci/drivers/testgpu')
    vendor = tmp_path / 'pci.ids'
    vendor.write_text('8086  Example Vendor\n\tabcd  Example GPU\n')
    monkeypatch.setattr(hardware, 'PCI_IDS', (vendor,))
    identity = hardware.identify_hardware.__wrapped__()
    assert identity == {
        'manufacturer': 'raspberrypi', 'model': 'Raspberry Pi test model', 'cpu_model': 'Example CPU',
        'gpus': [{'bus': device.name, 'manufacturer': 'Example Vendor', 'vendor_id': '8086', 'device_id': 'abcd',
                  'driver': 'testgpu', 'model': 'Example GPU'}],
    }


def test_arm_cpu_part_when_model_name_is_generic(tmp_path, monkeypatch):
    cpuinfo = tmp_path / 'cpuinfo'
    cpuinfo.write_text('model name : ARMv8 Processor\nCPU implementer : 0x41\nCPU part : 0xd08\n')
    monkeypatch.setattr(hardware, 'CPU_INFO', cpuinfo)
    assert hardware.cpu_model() == 'Cortex-A72'
