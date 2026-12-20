import type { ReactNode } from 'react'
import type { Collector, Snapshot } from './api'
import { capacity, duration, localTime, rate, valueText as value } from './format'
import type { Resource } from './routes'

export const collectorNames: Record<Collector, string> = {
  cpu: 'CPU', memory: 'Memory', disk: 'Storage', network: 'Network', temperature: 'Temperature', system: 'System',
}
const fromResource = { cpu: 'cpu', memory: 'memory', storage: 'disk', network: 'network', hardware: 'system' } as const
const missing = 'Unavailable'
const percent = (v?: number | null) => value(v, '%')

function Card({ title, subtitle, rows, children }: { title: string; subtitle?: string; rows?: [string, ReactNode][]; children?: ReactNode }) {
  return <article className="panel detail-panel resource-card"><header><h3>{title}</h3>{subtitle && <small>{subtitle}</small>}</header>
    {rows && <dl className="detail-rows">{rows.map(([key, item]) => <div key={key}><dt>{key}</dt><dd>{item ?? missing}</dd></div>)}</dl>}{children}</article>
}

function Meter({ reading }: { reading?: number | null }) {
  return reading != null ? <meter min={0} max={100} value={reading} aria-label="Utilization" /> : null
}

export function Sampling({ snapshot }: { snapshot: Snapshot }) {
  const { sampling } = snapshot
  const keys = (Object.keys(collectorNames) as Collector[]).filter(key => key !== 'system' || snapshot.collectors)
  return <section className="collection">
    <header className="section-heading"><h2>Collection health</h2>{sampling && <small>Agent process · {sampling.mode ?? 'unknown'}</small>}</header>
    <div className="panel">
      <table><thead><tr><th>Collector</th><th>Status</th><th>Last reading</th><th>Interval</th><th>Target</th>
        {sampling && <><th>Wall time</th><th>CPU time</th></>}</tr></thead>
        <tbody>{keys.map(key => {
          const f = snapshot.freshness[key]
          return <tr key={key}>
            <th scope="row">{collectorNames[key]}{f.throttle_reason && <p className="throttle">Throttled · {f.throttle_reason}</p>}</th>
            <td><span className={`sample ${f.status}`}>{f.status}</span></td>
            <td data-label="Last reading">{f.sampled_at ? `${duration(f.age_seconds)} ago` : missing}</td>
            <td data-label="Interval">{value(f.actual_interval_seconds, ' s', 2)}</td>
            <td data-label="Target">{value(f.interval_seconds, ' s')}</td>
            {sampling && <><td data-label="Wall time">{value(f.wall_ms, ' ms', 2)}</td>
              <td data-label="CPU time">{value(f.cpu_ms, ' ms', 2)}</td></>}
          </tr>
        })}</tbody>
      </table>
      {sampling && <footer>
        <strong>Agent overhead</strong>
        <span>CPU {value(sampling.process_cpu_percent, '%', 3)} of one core</span>
        <span>Resident memory {capacity(sampling.process_rss_bytes)}</span>
        <small>Updated about every 30 seconds</small>
      </footer>}
    </div>
  </section>
}

export function ResourceDetails({ resource, snapshot }: { resource: Exclude<Resource, 'overview'>; snapshot: Snapshot }) {
  const data = snapshot.collectors
  if (!data) return <p className="notice">This account can view aggregate readings and history, but not host-specific details.</p>
  const f = snapshot.freshness[fromResource[resource]]
  const { cpu, memory, disk, network, system, temperature } = data
  const hardware = system?.hardware
  let cards: ReactNode
  switch (resource) {
    case 'cpu': {
      const load = cpu?.load_average
      cards = <>
        <Card title="Processor" rows={[
          ['Model', hardware?.cpu_model], ['Logical cores', value(cpu?.logical_cores)], ['Physical cores', value(cpu?.physical_cores)],
          ['Load average · 1 / 5 / 15 min', load ? ['1m', '5m', '15m'].map(key => value(load[key], '', 2)).join(' / ') : missing],
        ]} />
        <Card title="Per-core readings" subtitle="Frequency can update more slowly">
          {cpu?.per_core_percent?.length ? <div className="core-grid">{cpu.per_core_percent.map((reading, i) => {
            const freq = cpu.per_core_frequency_mhz?.[i]
            return <div className="core" key={i}><div><strong>Core {i}</strong><span>{percent(reading)}</span></div><Meter reading={reading} />
              <small title={freq ? `Min ${value(freq.min, ' MHz')} · Max ${value(freq.max, ' MHz')}` : undefined}>
                {value(freq?.current, ' MHz', 0)}{cpu.per_core_scaling_governor?.[i] && ` · ${cpu.per_core_scaling_governor[i]}`}</small></div>
          })}</div> : <p className="subtle">No per-core readings.</p>}
        </Card>
      </>
      break
    }
    case 'memory':
      cards = ([['ram', 'Physical memory'], ['swap', 'Swap space']] as const).map(([key, title]) => {
        const reading = memory?.[key]
        return <Card key={key} title={title} subtitle={key === 'swap' && reading?.total_bytes === 0 ? 'Not configured' : undefined} rows={[
          ['Used', capacity(reading?.used_bytes)], ['Total', capacity(reading?.total_bytes)],
          [key === 'ram' ? 'Available' : 'Free', capacity(key === 'ram' ? reading?.available_bytes : reading?.free_bytes)],
          ['Utilization', percent(reading?.usage_percent)],
        ]}><Meter reading={reading?.usage_percent} /></Card>
      })
      break
    case 'storage':
      cards = <>
        <Card title="Mounted filesystems" subtitle="Space used and available">
          {disk?.filesystems?.length ? <div className="nested-details">{disk.filesystems.map((fs, i) => <details key={`${fs.mountpoint}-${i}`}>
            <summary><strong>{fs.mountpoint}</strong><span>{capacity(fs.used_bytes)} / {capacity(fs.total_bytes)} · {percent(fs.usage_percent)}</span></summary>
            <dl className="detail-rows">{([['Device', fs.device], ['Filesystem', fs.filesystem], ['Free', capacity(fs.free_bytes)], ['Mount options', fs.mount_options]] as const).map(([label, val]) =>
              <div key={label}><dt>{label}</dt><dd>{val ?? missing}</dd></div>)}</dl><Meter reading={fs.usage_percent} />
          </details>)}</div> : <p className="subtle">No filesystem readings.</p>}
        </Card>
        <Card title="Block device I/O" subtitle="Rates and counters since boot">
          {Object.entries(disk?.io ?? {}).length ? <div className="nested-details">{Object.entries(disk?.io ?? {}).map(([device, stats]) => <details key={device}>
            <summary><strong>{device}</strong><span>Read {rate(stats.read_bytes_per_second)} · Write {rate(stats.write_bytes_per_second)}</span></summary>
            <dl className="detail-rows">{([['Read / written', `${capacity(stats.read_bytes)} / ${capacity(stats.write_bytes)}`],
              ['Read / write operations', `${value(stats.read_count)} / ${value(stats.write_count)}`],
              ['Read / write time', `${value(stats.read_time_ms, ' ms')} / ${value(stats.write_time_ms, ' ms')}`]] as const).map(([label, val]) =>
              <div key={label}><dt>{label}</dt><dd>{val}</dd></div>)}</dl>
          </details>)}</div> : <p className="subtle">No block device readings.</p>}
        </Card>
      </>
      break
    case 'network':
      cards = Object.entries(network?.interfaces ?? {}).sort(([, a], [, b]) => Number(b.type === 'physical') - Number(a.type === 'physical')).map(([name, nic]) =>
        <Card key={name} title={name} subtitle={`${nic.is_up == null ? 'Unknown state' : nic.is_up ? 'Up' : 'Down'} · ${nic.type}`} rows={[
          ['Receive / send rate', `${rate(nic.download_bytes_per_second)} / ${rate(nic.upload_bytes_per_second)}`],
          ['Link speed', value(nic.link_speed_mbps, ' Mbps')], ['MTU', value(nic.mtu_bytes, ' B')],
          ['IPv4', nic.ipv4_addresses?.join(', ') || 'None reported'], ['IPv6', nic.ipv6_addresses?.join(', ') || 'None reported'],
          ['MAC address', nic.mac_address],
        ]}><details><summary>Traffic counters</summary><dl className="detail-rows">
          <div><dt>Received / sent</dt><dd>{capacity(nic.bytes_received)} / {capacity(nic.bytes_sent)}</dd></div>
          <div><dt>Packets in / out</dt><dd>{value(nic.packets_received)} / {value(nic.packets_sent)}</dd></div>
          <div><dt>Errors in / out</dt><dd>{value(nic.errors_in)} / {value(nic.errors_out)}</dd></div>
          <div><dt>Drops in / out</dt><dd>{value(nic.drops_in)} / {value(nic.drops_out)}</dd></div>
        </dl></details></Card>)
      if (!network?.interfaces || !Object.keys(network.interfaces).length) cards = <Card title="Interfaces"><p>No interface readings.</p></Card>
      break
    case 'hardware':
      cards = <>
        <Card title="System identity" rows={[
          ['Manufacturer', hardware?.manufacturer], ['Model', hardware?.model], ['CPU model', hardware?.cpu_model],
          ['Architecture', system?.architecture], ['OS', system?.distribution ?? system?.os], ['Kernel', system?.kernel],
          ['Uptime', duration(system?.uptime_seconds)], ['Boot time', system?.boot_time && localTime(system.boot_time)],
          ['Power profile', system?.power_profile?.name], ['Profile source', system?.power_profile?.source],
        ]} />
        <Card title="Graphics">
          {hardware?.gpus?.length ? hardware.gpus.map(gpu => <dl className="detail-rows" key={gpu.bus}>
            <div><dt>{gpu.bus}</dt><dd>{gpu.model ?? gpu.manufacturer ?? 'Graphics device'}</dd></div>
            <div><dt>Driver</dt><dd>{gpu.driver ?? missing}</dd></div>
            {gpu.vendor_id && <div><dt>PCI ID</dt><dd>{gpu.vendor_id}:{gpu.device_id}</dd></div>}
          </dl>) : <p className="subtle">No graphics devices identified by the agent.</p>}
        </Card>
        <Card title="Temperature sensors" subtitle={`Temperature · ${snapshot.freshness.temperature.status}`} rows={
          Object.entries(temperature ?? {}).flatMap(([group, sensors]) => sensors.map((s, i) => [
            `${group} · ${s.label || `Sensor ${i + 1}`}`, <>{value(s.current_celsius, ' °C')}
              {(s.high_celsius != null || s.critical_celsius != null) && <small className="sensor-limit">{s.high_celsius != null && `High ${value(s.high_celsius, ' °C')}`}
                {s.critical_celsius != null && ` · Critical ${value(s.critical_celsius, ' °C')}`}</small>}</>,
          ] as [string, ReactNode]))
        }>{!temperature && <p className="subtle">No temperature sensors reported.</p>}</Card>
      </>
  }
  return <section className="resource-section"><header className="section-heading"><h2>{resource === 'hardware' ? 'Hardware inventory' : 'Current readings'}</h2>
    <small>{f.status}{f.sampled_at && ` · sampled ${duration(f.age_seconds)} ago`}</small></header>
    {f.throttle_reason && <p className="notice">Throttled to {f.interval_seconds}s · {f.throttle_reason}</p>}
    <div className={`resource-grid resource-${resource}`}>{cards}</div>
  </section>
}
