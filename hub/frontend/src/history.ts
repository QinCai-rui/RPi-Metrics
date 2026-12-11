import { useMemo } from 'react'
import type { Collector, History, Snapshot } from './api'

export const metrics = [
  { key: 'cpu_percent', label: 'CPU', collector: 'cpu', color: 'primary', unit: '%' },
  { key: 'ram_percent', label: 'Memory', collector: 'memory', color: 'memory', unit: '%' },
  { key: 'swap_percent', label: 'Swap', collector: 'memory', color: 'swap', unit: '%' },
  { key: 'disk_percent', label: 'Disk peak', collector: 'disk', color: 'secondary', unit: '%' },
  { key: 'temperature_celsius', label: 'Temperature', collector: 'temperature', color: 'temperature', unit: ' °C' },
] as const

const channels = [...metrics,
  { key: 'download_bytes_per_second', label: 'Download', collector: 'network', color: 'primary', unit: ' MiB/s' },
  { key: 'upload_bytes_per_second', label: 'Upload', collector: 'network', color: 'secondary', unit: ' MiB/s' },
] as const
export type Channel = typeof channels[number]['key']
export type ChartSeries = {
  label: string; color: typeof channels[number]['color']; maxGap: number; points: [number, number | null][]
}
export type HistoryWindow = { series: Record<Channel, ChartSeries>; start: number; end: number }

export function useHistoryWindow(history: History | null, hours: number, snapshot: Snapshot | null): HistoryWindow {
  // Ages change on every poll; only a change in sampling cadence affects the plots.
  const cadences = channels.map(({ collector }) => snapshot?.freshness[collector as Collector]?.interval_seconds ?? 0).join(',')
  return useMemo(() => {
    const intervals = cadences.split(',').map(Number)
    const anchor = Date.parse(history?.window_end ?? '') || Date.now()
    const cutoff = anchor - hours * 3600000
    const hourly = history?.resolution === 'hour'
    let start = hourly ? Math.floor(cutoff / 3600000) * 3600000 : cutoff
    let end = anchor
    const series = {} as Record<Channel, ChartSeries>
    channels.forEach(({ key, label, color, unit }, index) => {
      const points: ChartSeries['points'] = []
      for (const [stamp, value] of history?.series[key] ?? []) {
        const time = Date.parse(stamp)
        if (!Number.isFinite(time)) continue
        start = Math.min(start, time)
        end = Math.max(end, time)
        points.push([time, unit === ' MiB/s' && value != null ? value / 1048576 : value])
      }
      // A range can contain both active and idle polling. Keep normal idle samples connected.
      series[key] = { label, color, points, maxGap: hourly ? 5400000 : Math.max(300000, intervals[index] * 2500) }
    })
    return { series, start, end }
  }, [history, hours, cadences])
}
