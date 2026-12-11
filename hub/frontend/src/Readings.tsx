import { useMemo, type CSSProperties } from 'react'
import { ArrowsDownUpIcon, CpuIcon, HardDriveIcon, MemoryIcon, SwapIcon, ThermometerIcon } from '@phosphor-icons/react'
import type { Collector, Snapshot } from './api'
import { capacity, duration, rate, valueText } from './format'
import { Sparkline } from './Graph'
import { metrics, type ChartSeries, type HistoryWindow } from './history'
import { useTheme } from './Theme'

const icons = { cpu_percent: CpuIcon, ram_percent: MemoryIcon, swap_percent: SwapIcon, disk_percent: HardDriveIcon, temperature_celsius: ThermometerIcon }
const collectorNames: Record<Collector, string> = { cpu: 'CPU', memory: 'Memory', disk: 'Disk', network: 'Network', temperature: 'Temperature', system: 'System' }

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

export function Readings({ snapshot, window, loading }: { snapshot: Snapshot | null; window: HistoryWindow; loading: boolean }) {
  const terminal = useTheme().theme === 'terminal'
  const data = snapshot?.collectors
  const summary = snapshot?.summary ?? {}
  const disk = data?.disk?.filesystems?.find(fs => fs.usage_percent != null && fs.usage_percent === summary.disk_percent)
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
      <small>{terminal ? 'Poll / 2s' : 'Latest saved samples'}</small></header>
    <div className="readings">
      {metrics.map(({ label, key, collector, unit, color }) => {
        const value = summary[key]
        const Icon = icons[key]
        return <article className={`metric-card tone-${color}`} key={key}>
          <h3><Icon />{label}<Stale snapshot={snapshot} collector={collector} /></h3>
          {terminal && <div className="meter" aria-hidden="true" title={unit === '%' ? undefined : 'Scale: 0 to 100 °C'}>
            <span style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} /></div>}
          <div className="metric-value"><ReadingValue value={value} unit={unit.trim()} loading={loading} /></div>
          <p className="metric-detail">{details[key]}</p>
          {!terminal && <Trend first={window.series[key]} window={window} unit={unit} />}
        </article>
      })}
      <article className="metric-card network-card"><h3><ArrowsDownUpIcon />Network<Stale snapshot={snapshot} collector="network" /></h3>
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

function DetailRows({ rows }: { rows: [string, string][] }) {
  return <dl className="detail-rows">{rows.map(([name, value], index) => <div key={index}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
}

export function Collectors({ snapshot }: { snapshot: Snapshot }) {
  const data = snapshot.collectors
  const system = data?.system
  const filesystems = data?.disk?.filesystems ?? []
  const interfaces = Object.entries(data?.network?.interfaces ?? {}).filter(([, info]) => info.type !== 'loopback')
  const collectors = (Object.keys(collectorNames) as Collector[]).filter(key => data || key !== 'system')
  const current = collectors.filter(key => snapshot.freshness[key].status === 'current').length
  return <section className="details-section" aria-labelledby="details-heading">
    <header className="section-heading"><h2 id="details-heading">Host details</h2></header>
    <div className="detail-grid">
      {data && <article className="panel detail-panel system-panel"><h3>System information</h3>
        <DetailRows rows={[
          ['OS', system?.distribution ?? system?.os ?? 'Unavailable'], ['Kernel', system?.kernel ?? 'Unavailable'],
          ['Architecture', system?.architecture ?? 'Unavailable'], ['Uptime', duration(system?.uptime_seconds)],
          ['Power profile', system?.power_profile?.name ?? 'Unavailable'],
        ]} />
        <details><summary>Hardware readings</summary><DetailRows rows={[
          ['Logical cores', valueText(data.cpu?.logical_cores)], ['Load average (1m)', valueText(data.cpu?.load_average?.['1m'], '', 2)],
          ['RAM used / total', usedOfTotal(data.memory?.ram) ?? 'Unavailable'], ['Swap used / total', usedOfTotal(data.memory?.swap) ?? 'Unavailable'],
          ...Object.entries(data.temperature ?? {}).flatMap(([name, sensors]) => sensors.map((sensor, index): [string, string] =>
            [`${name} / ${sensor.label || index + 1}`, valueText(sensor.current_celsius, ' °C')]))
        ]} /></details>
      </article>}
      <article className="panel detail-panel freshness-panel"><header><h3>Collector freshness</h3><small>{current} / {collectors.length} current</small></header>
        <dl className="detail-rows">{collectors.map(key => {
          const { status, age_seconds } = snapshot.freshness[key]
          return <div key={key}><dt>{collectorNames[key]}</dt><dd className={'sample ' + status} title={status}>
            {status === 'unavailable' ? 'Unavailable' : `${status === 'stale' ? 'Stale · ' : ''}${duration(age_seconds)} ago`}
          </dd></div>
        })}</dl>
      </article>
      {data && <article className="panel detail-panel storage-panel"><h3>Storage &amp; network</h3>
        <table><caption className="visually-hidden">Filesystems</caption><thead><tr><th>Mount</th><th>Used / total</th><th>Usage</th></tr></thead>
          <tbody>{filesystems.map((fs, i) => <tr key={i}><th scope="row">{fs.mountpoint}</th><td>{usedOfTotal(fs) ?? 'Unavailable'}</td>
            <td className="fs-usage" style={{ '--usage': `${Math.min(100, Math.max(0, fs.usage_percent ?? 0))}%` } as CSSProperties}>{valueText(fs.usage_percent, '%')}</td></tr>)}
            {!filesystems.length && <tr><td colSpan={3}>No filesystem readings</td></tr>}</tbody></table>
        <table><caption className="visually-hidden">Network interfaces</caption><thead><tr><th>Interface</th><th>Down</th><th>Up</th></tr></thead>
          <tbody>{interfaces.map(([name, info]) => <tr key={name}><th scope="row">{name}</th><td>{rate(info.download_bytes_per_second)}</td><td>{rate(info.upload_bytes_per_second)}</td></tr>)}
            {!interfaces.length && <tr><td colSpan={3}>No interface readings</td></tr>}</tbody></table>
      </article>}
    </div>
  </section>
}
