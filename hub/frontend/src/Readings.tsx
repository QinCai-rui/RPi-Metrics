import { useMemo, type ComponentProps } from 'react'
import { ArrowsDownUpIcon, CpuIcon, HardDriveIcon, MemoryIcon, SwapIcon, ThermometerIcon, ClockIcon } from '@phosphor-icons/react'
import type { Collector, Snapshot } from './api'
import { capacity, valueText, duration, rate } from './format'
import { Sparkline } from './Graph'
import { metrics, type ChartSeries, type HistoryWindow } from './history'
import type { Resource } from './routes'
import { useTheme } from './Theme'

const icons = { cpu_percent: CpuIcon, ram_percent: MemoryIcon, swap_percent: SwapIcon, disk_percent: HardDriveIcon, temperature_celsius: ThermometerIcon }
const pages = { cpu_percent: 'cpu', ram_percent: 'memory', swap_percent: 'memory', disk_percent: 'storage', temperature_celsius: 'hardware' } as const

function Trend({ first, second, window, unit }: { first: ChartSeries; second?: ChartSeries; window: HistoryWindow; unit: string }) {
  const series = useMemo(() => second ? [first, second] : [first], [first, second])
  return <Sparkline series={series} start={window.start} end={window.end} unit={unit} />
}

function usedOfTotal(memory?: { used_bytes: number | null; total_bytes: number | null }) {
  return memory && memory.used_bytes != null && memory.total_bytes != null
    ? `${capacity(memory.used_bytes)} / ${capacity(memory.total_bytes)}` : null
}

function ReadingValue({ value, unit, loading }: { value?: number | null; unit: string; loading: boolean }) {
  if (loading) return <span className="skeleton" aria-label="Loading reading" />
  if (value == null) return <span aria-label="Unavailable" title="Unavailable">—</span>
  return <>{valueText(value, '', unit === 'MiB/s' ? 2 : 1)}<small>{unit}</small></>
}

function Stale({ snapshot, collector }: { snapshot: Snapshot | null; collector: Collector }) {
  return snapshot?.freshness[collector].status === 'stale' ? <span className="stale-label">Stale</span> : null
}

export function Readings({ snapshot, window, loading, link, live }: { snapshot: Snapshot | null; window: HistoryWindow; loading: boolean; live: boolean; link: (resource: Resource) => ComponentProps<'a'> }) {
  const { theme } = useTheme()
  const terminal = theme === 'terminal'
  const data = snapshot?.collectors
  const summary = snapshot?.summary ?? {}
  const disk = data?.disk?.filesystems?.find(fs => fs.usage_percent != null && fs.usage_percent === summary.disk_percent)

  if (theme === 'classic') {
    const system = data?.system
    const addresses = Object.values(data?.network?.interfaces ?? {})
      .filter(info => info.type !== 'loopback' && info.is_up !== false)
      .flatMap(info => info.ipv4_addresses ?? [])
    const rows: [string, string | null | undefined, Collector, Resource, typeof CpuIcon][] = [
      ['System Uptime', duration(system?.uptime_seconds), 'system', 'hardware', ClockIcon],
      ['IPv4 Address', addresses.join(', '), 'network', 'network', ArrowsDownUpIcon],
      ['CPU Usage', valueText(summary.cpu_percent, '%'), 'cpu', 'cpu', CpuIcon],
      ['Temperature', valueText(summary.temperature_celsius, ' °C'), 'temperature', 'hardware', ThermometerIcon],
      ['RAM', usedOfTotal(data?.memory?.ram), 'memory', 'memory', MemoryIcon],
      ['Swap', usedOfTotal(data?.memory?.swap), 'memory', 'memory', SwapIcon],
      ['Disk Usage', valueText(summary.disk_percent, '%'), 'disk', 'storage', HardDriveIcon],
      [disk ? 'Disk Space (' + disk.mountpoint + ')' : 'Disk Space', usedOfTotal(disk), 'disk', 'storage', HardDriveIcon],
      ['Download', rate(summary.download_bytes_per_second), 'network', 'network', ArrowsDownUpIcon],
      ['Upload', rate(summary.upload_bytes_per_second), 'network', 'network', ArrowsDownUpIcon],
      ['System Model', system?.hardware?.model, 'system', 'hardware', CpuIcon],
      ['Kernel', system?.kernel, 'system', 'hardware', CpuIcon],
      ['Operating System', system?.distribution || system?.os, 'system', 'hardware', CpuIcon],
    ]
    return <section className="classic-stats" aria-busy={loading} aria-labelledby="readings-heading">
      <header className="section-heading">
        <h2 id="readings-heading">System Statistics Data</h2>
        <small>{live ? 'Live updates' : 'Latest samples'}</small>
      </header>
      <dl>{rows.map(([label, value, collector, resource, Icon]) =>
        <div key={label}>
          <dt><a {...link(resource)}><Icon />{label}:</a> <Stale snapshot={snapshot} collector={collector} /></dt>
          <dd>{loading ? 'Loading…' : value || 'Unavailable'}</dd>
        </div>
      )}</dl>
    </section>
  }

  const sensor = Object.entries(data?.temperature ?? {}).find(([, rows]) => rows.some(s => s.current_celsius != null && s.current_celsius === summary.temperature_celsius))
  const details = {
    cpu_percent: data?.cpu?.logical_cores != null ? `${data.cpu.logical_cores} logical cores` : 'All logical cores',
    ram_percent: usedOfTotal(data?.memory?.ram) ?? 'Physical memory',
    swap_percent: usedOfTotal(data?.memory?.swap) ?? 'Swap space',
    disk_percent: disk ? [disk.mountpoint, usedOfTotal(disk)].filter(Boolean).join(' · ') : 'Most-used filesystem',
    temperature_celsius: sensor?.[0] ?? 'Hottest sensor',
  }
  const interfaces = Object.entries(data?.network?.interfaces ?? {}).filter(([, info]) => !['loopback', 'virtual'].includes(info.type)).map(([name]) => name).join(' + ')
  return <section className="snapshot-section" aria-busy={loading} aria-labelledby="readings-heading">
    <header className="section-heading"><h2 id="readings-heading">{terminal ? '01 / Resource snapshot' : 'Current readings'}</h2>
      <small>{live ? 'Live updates' : 'Latest samples'}</small></header>
    <div className="readings">
      {metrics.map(({ label, key, collector, unit, color }) => {
        const value = summary[key]
        const Icon = icons[key]
        return <article className={`metric-card tone-${color}`} key={key}>
          <h3><a {...link(pages[key])}><Icon />{label}</a><Stale snapshot={snapshot} collector={collector} /></h3>
          {terminal && <div className="meter" aria-hidden="true" title={unit === '%' ? undefined : 'Scale: 0 to 100 °C'}>
            <span style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} /></div>}
          <div className="metric-value"><ReadingValue value={value} unit={unit.trim()} loading={loading} /></div>
          <p className="metric-detail">{details[key]}</p>
          {!terminal && <Trend first={window.series[key]} window={window} unit={unit} />}
        </article>
      })}
      <article className="metric-card network-card"><h3><a {...link('network')}><ArrowsDownUpIcon />Network</a><Stale snapshot={snapshot} collector="network" /></h3>
        <div className="network-readings">{(['download_bytes_per_second', 'upload_bytes_per_second'] as const).map((key, index) => {
          const line = window.series[key]
          return <div key={key}><span className="direction">{line.label}</span>
            <div className="metric-value" aria-label={line.label}><span className="arrow" aria-hidden="true">{index ? '↑' : '↓'}</span>
              <ReadingValue value={summary[key] == null ? null : summary[key]! / 1048576} unit="MiB/s" loading={loading} /></div>
            {terminal && <><Trend first={line} window={window} unit=" MiB/s" /><p className="metric-detail">{interfaces || 'Aggregate rate'}</p></>}
          </div>
        })}</div>
        {!terminal && <Trend first={window.series.download_bytes_per_second} second={window.series.upload_bytes_per_second} window={window} unit=" MiB/s" />}
      </article>
    </div>
  </section>
}
