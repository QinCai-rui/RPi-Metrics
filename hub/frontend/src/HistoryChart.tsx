import { useMemo, useState } from 'react'
import { ChartLineIcon } from '@phosphor-icons/react'
import type { History, Snapshot } from './api'
import { valueText } from './format'
import { Graph } from './Graph'
import { metrics, type ChartSeries, type HistoryWindow } from './history'

const ranges = [[1, '1h'], [6, '6h'], [24, '24h'], [168, '7d'], [2160, '90d']] as const

export function HistoryRange({ hours, onChange }: { hours: number; onChange: (value: number) => void }) {
  return <div className="history-range" role="group" aria-label="History range">
    <span>History range</span>
    {ranges.map(([value, label]) => <button type="button" key={value} aria-pressed={value === hours}
      onClick={() => { if (value !== hours) onChange(value) }}>{label}</button>)}
  </div>
}

export function HistoryCharts({ history, window, hours, snapshot, failed }: {
  history: History | null; window: HistoryWindow; hours: number; snapshot: Snapshot | null; failed: boolean
}) {
  const [selection, setSelection] = useState('pair')
  const { series, start, end } = window
  const chosen = metrics.find(metric => metric.key === selection)
  const resource = useMemo(() => chosen ? [series[chosen.key]] : [series.cpu_percent, series.ram_percent], [series, chosen])
  const network = useMemo(() => [series.download_bytes_per_second, series.upload_bytes_per_second], [series])
  const range = ranges.find(([value]) => value === hours)?.[1]
  const resourceKeys = chosen ? [chosen.key] : ['cpu_percent', 'ram_percent']
  const emptyText = history ? 'No readings in this range.' : failed ? 'History unavailable. Retrying…' : 'Loading history…'

  function plot(lines: ChartSeries[], keys: string[], unit: string, label: string) {
    return <>
      <div className="legend" aria-label="Latest readings">{lines.map(({ color, label }, index) => {
        const raw = snapshot?.summary[keys[index]]
        const reading = unit === ' MiB/s' && raw != null ? raw / 1048576 : raw
        return <span key={label} className={`plot-value tone-${color}`}>{label} {raw != null && <b>{valueText(reading, unit, unit === ' MiB/s' ? 2 : 1)}</b>}</span>
      })}</div>
      {lines.some(s => s.points.some(([, value]) => value != null))
        ? <Graph key={label} series={lines} start={start} end={end} unit={unit} label={label} />
        : <div className="chart-empty" role="status"><ChartLineIcon size={21} />{emptyText}</div>}
    </>
  }

  return <section className="history-section" aria-labelledby="history-heading">
    <div className="section-heading"><h2 id="history-heading">Metric history</h2></div>
    {failed && history && <p className="notice" role="status">Could not refresh history. Showing the previous readings.</p>}
    <div className="chart-grid">
      <article className="chart-panel panel">
        <header><div className="chart-title"><span className="panel-index" aria-hidden="true">02 /</span>
          <h3><label htmlFor="resource-metric" className="visually-hidden">Resource metric</label>
            <select id="resource-metric" value={selection} onChange={event => setSelection(event.target.value)}>
              <option value="pair">CPU &amp; memory</option>
              {metrics.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select></h3></div><small>{range}</small></header>
        {plot(resource, resourceKeys, chosen?.unit ?? '%', chosen?.label ?? 'CPU and memory')}
      </article>
      <article className="chart-panel panel">
        <header><h3><span className="panel-index" aria-hidden="true">03 / </span>Network throughput <small>· MiB/s</small></h3><small>{range}</small></header>
        {plot(network, ['download_bytes_per_second', 'upload_bytes_per_second'], ' MiB/s', 'Network traffic')}
      </article>
    </div>
  </section>
}
