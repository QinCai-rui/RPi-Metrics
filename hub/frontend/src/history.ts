import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type History, type Point, type Snapshot } from './api'

export const metrics = [
  { key: 'cpu_percent', label: 'CPU', collector: 'cpu', color: 'primary', unit: '%' },
  { key: 'ram_percent', label: 'Memory', collector: 'memory', color: 'memory', unit: '%' },
  { key: 'swap_percent', label: 'Swap', collector: 'memory', color: 'swap', unit: '%' },
  { key: 'root_disk_percent', label: 'Root disk', collector: 'disk', color: 'secondary', unit: '%' },
  { key: 'temperature_celsius', label: 'Temperature', collector: 'temperature', color: 'temperature', unit: ' °C' },
] as const
const channels = [...metrics,
  { key: 'download_bytes_per_second', label: 'Download', collector: 'network', color: 'primary', unit: ' MiB/s', divisor: 1048576 },
  { key: 'upload_bytes_per_second', label: 'Upload', collector: 'network', color: 'secondary', unit: ' MiB/s', divisor: 1048576 },
] as const
export type Channel = typeof channels[number]['key']
export type ChartSeries = { label: string; color: typeof channels[number]['color']; maxGap: number; points: Point[] }
export type HistoryWindow = { series: Record<Channel, ChartSeries>; start: number; end: number }
export type Range = { hours: number } | { start: number; end: number }

function merge(previous: History | null, next: History) {
  if (!previous || previous.resolution_seconds !== next.resolution_seconds) return next
  const series: History['series'] = {}
  for (const { key } of channels) {
    series[key] = (previous.series[key] ?? []).filter(([at]) => at >= next.window_start
      && (next.replace_from == null || at < next.replace_from)).concat(next.series[key] ?? [])
  }
  return { ...next, series }
}

export function useSavedHistory(path: string, range: Range, visible: boolean, onError: (error: unknown) => void) {
  const query = 'hours' in range ? `hours=${range.hours}` : `start=${range.start}&end=${range.end}`
  const cache = useRef<{ key: string; data: History } | null>(null)
  const [state, setState] = useState<{ query: string; history: History | null; failed: boolean }>()
  useEffect(() => {
    if (!visible) return
    const key = `${path}?${query}`
    let data = cache.current?.key === key ? cache.current.data : null
    const rolling = query.startsWith('hours=')
    if (data && !rolling) {
      setState({ query, history: data, failed: false })
      return
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      let failed = false
      try {
        const after = rolling && data?.cursor != null ? `&after=${data.cursor}` : ''
        const next = await api<History>(`${path}/history?${query}${after}`, { signal: controller.signal })
        if (controller.signal.aborted) return
        data = after ? merge(data, next) : next
        cache.current = { key, data }
      } catch (error) {
        if (controller.signal.aborted) return
        onError(error)
        failed = true
      }
      if (controller.signal.aborted) return
      setState({ query, history: data, failed })
      if (rolling || failed) timer = setTimeout(refresh, failed ? 15000 : 60000)
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [query, path, visible, onError])
  return state?.query === query ? state : { history: null, failed: false }
}

export function appendLive(history: History | null, snapshot: Snapshot | null, end: number): History {
  const start = end - 120
  const series: History['series'] = {}
  for (const { key, collector } of channels) {
    const stamp = Date.parse(snapshot?.freshness[collector].sampled_at ?? '') / 1000
    const points = (history?.series[key] ?? []).filter(([at]) => at >= start)
    if (snapshot?.live_confirmed && snapshot.host.status === 'online' && stamp >= start && stamp > (points.at(-1)?.[0] ?? -Infinity)) {
      points.push([stamp, snapshot.summary[key] ?? null])
    }
    series[key] = points.slice(-125)
  }
  return { series, resolution_seconds: 0, window_start: start, window_end: end, cursor: null, replace_from: null }
}

export function chartPoint([time, avg, low, high, coverage, legacy]: Point, start: number, divisor: number): Point {
  return [Math.max(start, time * 1000), avg == null ? null : avg / divisor,
    low == null ? low : low / divisor, high == null ? high : high / divisor, coverage,
    legacy == null ? legacy : legacy / divisor]
}

// Keep the full buffer, but let new traces fill the plot as readings arrive.
export function traceStart(history: History) {
  if (history.resolution_seconds !== 0) return history.window_start
  let first = history.window_end - 15
  for (const points of Object.values(history.series)) {
    if (points.length) first = Math.min(first, points[0][0])
  }
  return Math.max(history.window_start, first)
}

export function useHistoryWindow(history: History | null, range: Range): HistoryWindow {
  return useMemo(() => {
    const end = (history?.window_end ?? ('end' in range ? range.end : Date.now() / 1000)) * 1000
    const start = (history ? traceStart(history) : 'start' in range ? range.start : end / 1000 - range.hours * 3600) * 1000
    const series = {} as Record<Channel, ChartSeries>
    for (const channel of channels) {
      const { key, label, color, collector } = channel
      const divisor = 'divisor' in channel ? channel.divisor : 1
      const points = (history?.series[key] ?? []).map(point => chartPoint(point, start, divisor))
      const resolution = history?.resolution_seconds ?? 60
      series[key] = { label, color, points, maxGap: resolution ? resolution * 1500 : ['disk', 'temperature'].includes(collector) ? 24000 : 7500 }
    }
    return { series, start, end }
  }, [history, range])
}
