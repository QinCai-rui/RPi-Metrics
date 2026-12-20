import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { Point } from './api'
import { duration, valueText } from './format'
import type { ChartSeries } from './history'
import { useTheme } from './Theme'

const left = 50
const right = 12
const top = 12
const bottom = 25

function nearestIndex(times: number[], time: number) {
  let low = 0
  let high = times.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (times[mid] < time) low = mid + 1
    else high = mid
  }
  return low > 0 && time - times[low - 1] <= times[low] - time ? low - 1 : low
}

function scale(series: ChartSeries[], unit: string) {
  if (unit === '%') return { min: 0, max: 100 }
  let min = Infinity
  let max = -Infinity
  for (const { points } of series) {
    for (const [, value, lo, hi, , legacy] of points) {
      if (value == null) continue
      min = Math.min(min, lo ?? value, legacy ?? value)
      max = Math.max(max, hi ?? value, legacy ?? value)
    }
  }
  if (unit === ' °C') {
    const low = Math.floor((min - 1) / 5) * 5
    return { min: low, max: Math.max(low + 10, Math.ceil((max + 1) / 5) * 5) }
  }
  const step = 10 ** Math.floor(Math.log10(Math.max(0.1, max)))
  return { min: 0, max: Math.ceil(Math.max(0.1, max) / step) * step }
}

type PlotProps = { series: ChartSeries[]; start: number; end: number; unit: string }

function usePlot(canvas: RefObject<HTMLCanvasElement | null>, { series, start, end, unit }: PlotProps, miniature = false) {
  const { theme: appearance } = useTheme()
  useEffect(() => {
    const element = canvas.current!
    const { min, max } = scale(series, unit)
    const formatTime = new Intl.DateTimeFormat(undefined, end - start > 86400000
      ? { month: 'short', day: 'numeric' } : { hour: 'numeric', minute: '2-digit', ...(end - start < 180000 ? { second: '2-digit' } : {}) })
    function draw() {
      const width = element.clientWidth
      const height = element.clientHeight
      const pixelRatio = window.devicePixelRatio || 1
      element.width = width * pixelRatio
      element.height = height * pixelRatio
      const ctx = element.getContext('2d')
      const insetLeft = miniature ? 1 : left
      const insetTop = miniature ? 2 : top
      const base = height - (miniature ? 2 : bottom)
      const plotWidth = width - insetLeft - (miniature ? 1 : right)
      if (!ctx || plotWidth <= 0 || base <= insetTop) return
      ctx.scale(pixelRatio, pixelRatio)
      const theme = getComputedStyle(element)
      const text = theme.getPropertyValue('--muted').trim()
      const grid = theme.getPropertyValue('--line').trim()
      const x = (time: number) => insetLeft + (time - start) / (end - start) * plotWidth
      const y = (value: number) => base - (value - min) / (max - min) * (base - insetTop)
      ctx.font = `11px ${theme.fontFamily}`
      ctx.textAlign = 'right'
      for (let tick = 0; !miniature && tick <= 4; tick++) {
        const value = min + (max - min) * tick / 4
        const row = y(value)
        ctx.fillStyle = text
        ctx.fillText(valueText(value, unit === ' MiB/s' ? '' : unit, 3), left - 7, row + 4, left - 8)
        ctx.strokeStyle = grid
        ctx.setLineDash(appearance === 'studio' ? [2, 3] : [])
        ctx.beginPath()
        ctx.moveTo(left, Math.round(row) + .5)
        ctx.lineTo(left + plotWidth, Math.round(row) + .5)
        ctx.stroke()
      }
      ctx.setLineDash([])
      const columns = plotWidth > 470 ? 4 : plotWidth > 205 ? 2 : 1
      for (let tick = 0; !miniature && tick <= columns; tick++) {
        const time = start + (end - start) * tick / columns
        const column = x(time)
        ctx.fillStyle = text
        ctx.textAlign = tick === 0 ? 'left' : tick === columns ? 'right' : 'center'
        ctx.fillText(formatTime.format(time), column, height - 5)
      }
      ctx.save()
      ctx.beginPath()
      ctx.rect(insetLeft - 3, insetTop - 3, plotWidth + 6, base - insetTop + 6)
      ctx.clip()
      // Break the line at nulls and long gaps rather than interpolating missing readings.
      series.forEach(({ points, color, maxGap }, index) => {
        const stroke = theme.getPropertyValue(`--chart-${color}`).trim()
        if (!miniature) {
          ctx.strokeStyle = stroke
          ctx.globalAlpha = .35
          ctx.lineWidth = Math.max(1.5, Math.min(5, plotWidth / Math.max(1, points.length) * .25))
          ctx.beginPath()
          for (const [time, value, lo, hi] of points) {
            if (value != null && lo != null && hi != null && hi > lo) {
              ctx.moveTo(x(time), y(lo))
              ctx.lineTo(x(time), y(hi))
            }
          }
          ctx.stroke()
          ctx.globalAlpha = 1
          for (const [time, , , , , legacy] of points) {
            if (legacy == null) continue
            ctx.beginPath()
            ctx.arc(x(time), y(legacy), 3, 0, 2 * Math.PI)
            ctx.stroke()
          }
        }
        const segments: [number, number][][] = []
        let segment: [number, number][] = []
        let last = -Infinity
        for (const [time, value] of points) {
          if (value == null || time - last > maxGap) segment = []
          if (value == null) continue
          if (!segment.length) segments.push(segment)
          segment.push([x(time), y(value)])
          last = time
        }
        ctx.strokeStyle = stroke
        ctx.lineWidth = miniature ? 1.6 : 1.9
        ctx.lineJoin = 'round'
        for (const coordinates of segments) {
          ctx.beginPath()
          if (coordinates.length === 1) {
            const [px, py] = coordinates[0]
            ctx.arc(px, py, 2.4, 0, 2 * Math.PI)
            ctx.fillStyle = stroke
            ctx.fill()
            continue
          }
          for (const [px, py] of coordinates) ctx.lineTo(px, py)
          ctx.stroke()
          if (appearance === 'studio' || miniature) {
            ctx.lineTo(coordinates[coordinates.length - 1][0], base)
            ctx.lineTo(coordinates[0][0], base)
            ctx.closePath()
            const wash = ctx.createLinearGradient(0, insetTop, 0, base)
            wash.addColorStop(0, `${stroke}${index === 0 ? '45' : '30'}`)
            wash.addColorStop(1, `${stroke}06`)
            ctx.fillStyle = wash
            ctx.fill()
          }
        }
        const latest = points.at(-1)
        if (!miniature && latest && latest[1] != null) {
          ctx.beginPath()
          ctx.arc(x(latest[0]), y(latest[1]), 3, 0, 2 * Math.PI)
          ctx.fillStyle = stroke
          ctx.fill()
        }
      })
      ctx.restore()
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(element)
    return () => observer.disconnect()
  }, [canvas, series, start, end, unit, appearance, miniature])
}

export const Sparkline = memo(function Sparkline(props: PlotProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  usePlot(canvas, props, true)
  return <canvas ref={canvas} className="sparkline" aria-hidden="true" />
})

export function Graph({ series, start, end, unit, label, resolution, onZoom }: PlotProps & {
  label: string; resolution: number; onZoom?: (start: number, end: number) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [active, setActive] = useState<number | null>(null)
  const [inspection, setInspection] = useState<number | null>(null)
  const [drag, setDrag] = useState<[number, number] | null>(null)
  usePlot(canvas, { series, start, end, unit })
  const { times, samples } = useMemo(() => {
    const samples = new Map<number, (Point | undefined)[]>()
    series.forEach(({ points }, index) => {
      for (const point of points) {
        const [time] = point
        const row = samples.get(time) ?? []
        row[index] = point
        samples.set(time, row)
      }
    })
    return { times: [...samples.keys()].sort((a, b) => a - b), samples }
  }, [series])
  const readings = active == null ? undefined : samples.get(active)
  const latest = times[times.length - 1]
  const selectedIndex = inspection == null ? times.length - 1 : nearestIndex(times, inspection)
  const selected = times[selectedIndex]
  const value = (reading: number | null | undefined) => valueText(reading, unit, unit === ' MiB/s' ? 3 : 1)
  const date = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
  const describe = (time: number, row: (Point | undefined)[]) => `${date(time)}. ${series.map(({ label }, i) => `${label}: ${value(row[i]?.[1])}`).join(', ')}`
  const ratio = (clientX: number, element: HTMLCanvasElement) => {
    const rect = element.getBoundingClientRect()
    return Math.min(1, Math.max(0, (clientX - rect.left - left) / Math.max(1, rect.width - left - right)))
  }
  const span = end - start
  const minSpan = 60000
  function zoom(a: number, b: number) {
    if (b - a >= minSpan) onZoom?.(Math.floor(a / 1000), Math.min(Date.now() / 1000, Math.ceil(b / 1000)))
  }

  return <div className="graph">
    {onZoom && <div className="chart-actions">
      <button type="button" disabled={span < 2 * minSpan} onClick={() => {
        const middle = Math.max(start + span / 4, Math.min(end - span / 4, active ?? (start + end) / 2))
        zoom(middle - span / 4, middle + span / 4)
      }}>Zoom in</button>
      <small>Drag across the chart to zoom</small>
    </div>}
    <div className="plot">
      <canvas ref={canvas} tabIndex={0} role="img" aria-label={`${label}. Use arrow keys to inspect. ${describe(latest, samples.get(latest)!)}`}
        onPointerDown={event => {
          if (!onZoom || event.pointerType === 'touch' || event.button !== 0) return
          const at = ratio(event.clientX, event.currentTarget)
          event.currentTarget.setPointerCapture(event.pointerId)
          setDrag([at, at])
        }}
        onPointerMove={event => {
          const at = ratio(event.clientX, event.currentTarget)
          if (drag) setDrag([drag[0], at])
          else setActive(times[nearestIndex(times, start + at * span)])
        }}
        onPointerUp={event => {
          const at = ratio(event.clientX, event.currentTarget)
          if (drag && Math.abs(at - drag[0]) > .02) zoom(start + Math.min(at, drag[0]) * span, start + Math.max(at, drag[0]) * span)
          else setActive(times[nearestIndex(times, start + at * span)])
          setDrag(null)
        }}
        onPointerCancel={() => setDrag(null)} onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)}
        onKeyDown={event => {
          if (event.key === 'Escape') { setActive(null); setDrag(null) }
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          const index = active == null ? times.length - 1 : nearestIndex(times, active) + (event.key === 'ArrowLeft' ? -1 : 1)
          setActive(times[Math.max(0, Math.min(index, times.length - 1))])
        }} />
      {(drag || (active != null && readings)) && <div className="plot-overlay" aria-hidden="true">
        {drag ? <span className="plot-selection" style={{ left: `${100 * Math.min(...drag)}%`, width: `${100 * Math.abs(drag[1] - drag[0])}%` }} />
          : <span className="plot-guide" style={{ left: `${(active! - start) / span * 100}%` }} />}
      </div>}
      <div className={readings && !drag ? 'plot-tooltip' : 'visually-hidden'} role="status">
        {active != null && readings && !drag && <><time dateTime={new Date(active).toISOString()}>{date(active)}</time>
          {series.map(({ label, color }, index) => <span className={`plot-value tone-${color}`} key={label}>
            {label} <strong>{value(readings[index]?.[1])}</strong>
            {readings[index]?.[5] != null && ` · Legacy average ${value(readings[index]?.[5])}`}
          </span>)}</>}
      </div>
    </div>
    <details className="inspect-readings">
      <summary>Inspect readings</summary>
      <input type="range" min={0} max={times.length - 1} value={selectedIndex}
        aria-label={`${label} reading`} aria-valuetext={describe(selected, samples.get(selected)!)}
        onChange={event => setInspection(times[Number(event.target.value)])} />
      <p>{date(selected)} {resolution > 0 && '· bucket start'}</p>
      {series.map(({ label }, i) => {
        const [, avg, low, high, coverage, legacy] = samples.get(selected)?.[i] ?? []
        return <p key={label}><strong>{label}:</strong> {resolution && avg != null ? 'Average ' : ''}{value(avg)}
          {low != null && high != null && ` · Min ${value(low)} · Max ${value(high)} · ${duration(coverage)} covered`}
          {legacy != null && ` · Legacy average ${value(legacy)} (coverage unavailable)`}
          {coverage === null && avg != null && ' · Legacy average (coverage unavailable)'}</p>
      })}
    </details>
  </div>
}
