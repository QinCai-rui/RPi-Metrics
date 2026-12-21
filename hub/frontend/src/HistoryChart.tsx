import { useState, type FormEvent } from 'react'
import { ChartLineIcon } from '@phosphor-icons/react'
import type { History } from './api'
import { duration, localTime, valueText } from './format'
import { Graph } from './Graph'
import type { Channel, HistoryWindow, Range } from './history'
import type { Resource } from './routes'

const ranges = [[1, '1h'], [6, '6h'], [24, '24h'], [168, '7d'], [2160, '90d']] as const

function localInput(epoch: number) {
  const date = new Date(epoch * 1000)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}

export function HistoryRange({ range, window, onChange, live, showingLive, onMode, onReset }: {
  range: Range; window: HistoryWindow; onChange: (value: Range) => void; live: boolean; showingLive: boolean; onMode: (v: boolean) => void; onReset?: () => void
}) {
  const [custom, setCustom] = useState(false)
  const [error, setError] = useState('')
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const [start, end] = ['start', 'end'].map(key => Date.parse(String(values.get(key))) / 1000)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 1 || end - start > 90 * 86400 || end > Date.now() / 1000) {
      setError('Choose a start and end up to 90 days apart, ending no later than now.')
      return
    }
    setError(''); setCustom(false); onMode(false); onChange({ start, end })
  }
  return <div className="history-controls">
    <div className="history-range" role="group" aria-label="History range">
      {live && <button type="button" aria-pressed={showingLive} onClick={() => { onMode(true); setCustom(false) }}>Live trace</button>}
      {ranges.map(([hours, label]) => <button type="button" key={hours} aria-pressed={!showingLive && 'hours' in range && range.hours === hours}
        onClick={() => { setCustom(false); onMode(false); onChange({ hours }) }}>{label}</button>)}
      <button type="button" aria-expanded={custom} aria-pressed={!showingLive && 'start' in range}
        onClick={() => { setCustom(!custom); setError(''); onMode(false) }}>Custom</button>
    </div>
    {onReset && !showingLive && <button type="button" className="range-reset" onClick={onReset}>Reset zoom</button>}
    {custom && <form className="custom-range panel" onSubmit={apply}>
      <label>Start (local time)<input name="start" type="datetime-local" step="1" defaultValue={localInput(window.start / 1000)} required /></label>
      <label>End (local time)<input name="end" type="datetime-local" step="1" defaultValue={localInput(Math.min(window.end, Date.now()) / 1000)} required /></label>
      <button className="primary">Apply range</button>
      {error && <p role="alert" className="error">{error}</p>}
    </form>}
  </div>
}

type Plot = { label: string; unit: string; keys: Channel[] }
const compute: Plot = { label: 'CPU utilization', unit: '%', keys: ['cpu_percent'] }
const memory: Plot = { label: 'RAM and swap utilization', unit: '%', keys: ['ram_percent', 'swap_percent'] }
const disk: Plot = { label: 'Root filesystem usage (/)', unit: '%', keys: ['root_disk_percent'] }
const throughput: Plot = { label: 'Network throughput', unit: ' MiB/s', keys: ['download_bytes_per_second', 'upload_bytes_per_second'] }
const temperature: Plot = { label: 'Hottest sensor', unit: ' °C', keys: ['temperature_celsius'] }
const plots: Record<Resource, Plot[]> = {
  overview: [{ label: 'CPU and memory', unit: '%', keys: ['cpu_percent', 'ram_percent'] }, throughput],
  cpu: [compute], memory: [memory], storage: [disk], network: [throughput], hardware: [temperature],
}

export function HistoryCharts({ resource, history, window, failed, showingLive, children, onZoom }: {
  resource: Resource; history: History | null; window: HistoryWindow; failed: boolean; showingLive: boolean;
  children: React.ReactNode; onZoom?: (start: number, end: number) => void
}) {
  const { series, start, end } = window
  const points = Object.values(history?.series ?? {})
  const overlap = points.some(line => line.some(point => point[5] != null))
  const legacy = points.some(line => line.some(([, v, , , coverage]) => v != null && coverage === null))
  const caption = showingLive ? 'Up to 2 minutes in this tab' : history ?
    `${duration(history.resolution_seconds)} buckets · time-weighted avg / min / max${legacy ? ' · legacy buckets may have average only' : ''}${overlap ? ' · open circles show legacy averages' : ''}` : ''
  return <section className="history-section" aria-labelledby="history-heading">
    <header className="section-heading history-heading"><div><h2 id="history-heading">{showingLive ? 'Live trace' : 'Saved history'}</h2>
      {caption && <p className="history-caption">{caption}</p>}</div>{children}</header>
    {failed && !showingLive && <p className="notice" role="status">Could not refresh history. Retrying…</p>}
    <div className={`chart-grid${resource !== 'overview' ? ' single-chart' : ''}`}>
      {plots[resource].map(({ label, unit, keys }, i) => {
        const lines = keys.map(key => series[key])
        return <article className="chart-panel panel" key={label}>
          <header><h3><span className="panel-index" aria-hidden="true">0{i + 1} / </span>{label}{unit === ' MiB/s' && <small> · MiB/s</small>}</h3>
            {history && !showingLive && <small title="Range shown">{localTime(new Date(start).toISOString())} – {localTime(new Date(end).toISOString())}</small>}</header>
          <div className="legend" aria-label="Chart series">{lines.map(line => {
            const latest = line.points.at(-1)?.[1]
            return <span key={line.label} className={`plot-value tone-${line.color}`}>{line.label}
              {showingLive && latest != null && <strong title="Last plotted reading">{valueText(latest, unit, unit === ' MiB/s' ? 3 : 1)}</strong>}
            </span>
          })}</div>
          {lines.some(line => line.points.some(([, avg]) => avg != null)) ? <Graph series={lines} start={start} end={end} unit={unit}
            label={label} resolution={history?.resolution_seconds || 0} onZoom={onZoom} /> :
            <div className="chart-empty" role="status"><ChartLineIcon size={21} />{showingLive ? 'Waiting for live readings…' : history ? 'No readings in this range.' : failed ? 'History unavailable.' : 'Loading history…'}</div>}
        </article>
      })}
    </div>
  </section>
}
