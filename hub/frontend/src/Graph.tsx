import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { localTime, valueText } from './format'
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
    for (const [, value] of points) {
      if (value == null) continue
      min = Math.min(min, value)
      max = Math.max(max, value)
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
      ? { month: 'short', day: 'numeric' } : { hour: 'numeric', minute: '2-digit' })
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
      ctx.font = `10px ${theme.fontFamily}`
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
        ctx.lineWidth = miniature ? 1.6 : 1.5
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
            ctx.fillStyle = `${stroke}${index === 0 ? '18' : '0c'}`
            ctx.fill()
          }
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

export function Sparkline(props: PlotProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  usePlot(canvas, props, true)
  return <canvas ref={canvas} className="sparkline" aria-hidden="true" />
}

export function Graph({ series, start, end, unit, label }: PlotProps & { label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [active, setActive] = useState<number | null>(null)
  const [inspectionIndex, setInspectionIndex] = useState<number | null>(null)
  usePlot(canvas, { series, start, end, unit })
  const { times, samples, stats } = useMemo(() => {
    const samples = new Map<number, (number | null)[]>()
    const stats = series.map(({ points }, index) => {
      let total = 0, count = 0, peak = -Infinity
      for (const [time, value] of points) {
        if (value == null) continue
        const row = samples.get(time) ?? Array<number | null>(series.length).fill(null)
        row[index] = value
        samples.set(time, row)
        total += value
        count++
        peak = Math.max(peak, value)
      }
      return { count, peak: count ? peak : null, average: count ? total / count : null }
    })
    return { times: [...samples.keys()].sort((a, b) => a - b), samples, stats }
  }, [series])
  const readings = active == null ? undefined : samples.get(active)
  const latest = times[times.length - 1]
  const selectedIndex = Math.min(inspectionIndex ?? times.length - 1, times.length - 1)
  const selected = times[selectedIndex]
  const value = (reading: number | null | undefined) => valueText(reading, unit, unit === ' MiB/s' ? 2 : 1)
  const describe = (time: number, readings: (number | null)[]) =>
    `${localTime(new Date(time).toISOString())}. ${series.map(({ label }, index) => `${label}: ${value(readings[index])}`).join(', ')}`

  return <div className="graph">
    <div className="plot">
      <canvas ref={canvas} tabIndex={0} role="img"
        aria-label={`${label} history. Last plotted time: ${describe(latest, samples.get(latest)!)}`}
        onPointerMove={event => {
          const rect = event.currentTarget.getBoundingClientRect()
          const ratio = (event.clientX - rect.left - left) / (rect.width - left - right)
          setActive(ratio >= 0 && ratio <= 1 ? times[nearestIndex(times, start + ratio * (end - start))] : null)
        }}
        onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)}
        onKeyDown={event => {
          if (event.key === 'Escape') setActive(null)
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          const index = active == null ? times.length - 1 : nearestIndex(times, active) + (event.key === 'ArrowLeft' ? -1 : 1)
          setActive(times[Math.max(0, Math.min(index, times.length - 1))])
        }}
      />
      {active != null && readings && <div className="plot-overlay" aria-hidden="true">
        <span className="plot-guide" style={{ left: `${(active - start) / (end - start) * 100}%` }} />
      </div>}
      <div className={readings ? 'plot-tooltip' : 'visually-hidden'} role="status">
        {active != null && readings && <>
          <time dateTime={new Date(active).toISOString()}>{localTime(new Date(active).toISOString())}</time>
          {series.map(({ label, color }, index) => <span className={`plot-value tone-${color}`} key={label}>
            {label} <strong>{value(readings[index])}</strong>
          </span>)}
        </>}
      </div>
    </div>
    <details className="inspect-readings">
      <summary>Inspect readings</summary>
      <input type="range" min={0} max={times.length - 1} value={selectedIndex}
        aria-label={`${label} reading`} aria-valuetext={describe(selected, samples.get(selected)!)}
        onChange={event => setInspectionIndex(Number(event.target.value))} />
      <p>{describe(selected, samples.get(selected)!)}</p>
      {stats.map(({ count, peak, average }, i) => <p key={series[i].label}>{series[i].label}: {count} samples · Average {value(average)} · Peak {value(peak)}</p>)}
    </details>
  </div>
}
