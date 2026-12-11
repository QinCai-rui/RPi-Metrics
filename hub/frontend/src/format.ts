export function valueText(value: number | null | undefined, unit = '', digits = 1) {
  if (value == null || !Number.isFinite(value)) return 'Unavailable'
  return value.toLocaleString(undefined, { maximumFractionDigits: digits }) + unit
}

export function rate(value: number | null | undefined) {
  return valueText(value == null ? null : value / 1048576, ' MiB/s', 2)
}

export function capacity(value: number | null | undefined) {
  if (value == null) return 'Unavailable'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const i = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log2(Math.max(1, value)) / 10)))
  return valueText(value / 1024 ** i, ' ' + units[i], 2)
}

export function duration(seconds: number | null | undefined) {
  if (seconds == null) return 'Unavailable'
  if (seconds < 60) return Math.floor(seconds) + 's'
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm'
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ' + Math.floor(seconds % 3600 / 60) + 'm'
  return Math.floor(seconds / 86400) + 'd ' + Math.floor(seconds % 86400 / 3600) + 'h'
}

export function localTime(timestamp: string) {
  return new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
