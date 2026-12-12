import { expect, test } from 'bun:test'
import { appendLive, chartPoint } from '../src/history'
import type { Snapshot } from '../src/api'

test('agent and hub outages age out the trace without repeating the last sample', () => {
  const stamp = new Date(1000_000).toISOString()
  const sample = {
    live_confirmed: true, host: { status: 'online', last_contact: stamp },
    freshness: Object.fromEntries(['cpu', 'memory', 'network', 'disk', 'temperature'].map(key => [key, { sampled_at: stamp }])),
    summary: { cpu_percent: 42 },
  } as Snapshot
  const history = appendLive(null, sample, 1000)
  expect(history.series.cpu_percent).toEqual([[1000, 42]])
  sample.host.status = 'stale'
  expect(appendLive(history, sample, 1060).series.cpu_percent).toEqual([[1000, 42]])
  for (const data of [sample, null]) {
    const expired = appendLive(history, data, 1121)
    expect(expired.window_start).toBe(1001)
    expect(expired.series.cpu_percent).toEqual([])
  }
})

test('network conversion includes the legacy average and preserves coverage', () => {
  const mib = 1048576
  expect(chartPoint([10, 2*mib, mib, 3*mib, 60, 4*mib], 0, mib)).toEqual([10000, 2, 1, 3, 60, 4])
})
