export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers)
  if (options.method && options.method !== 'GET') headers.set('X-Fleetmuster-Request', '1')
  if (options.body) headers.set('Content-Type', 'application/json')
  const response = await fetch('/api/v1' + path, { ...options, headers })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const detail = body?.detail
    throw new ApiError(response.status, typeof detail === 'string' ? detail
      : Array.isArray(detail) ? detail[0]?.msg ?? 'Check the submitted values'
      : 'The hub could not complete the request')
  }
  if (response.status === 204) return undefined as T
  return response.json()
}

export const roles = ['admin', 'operator', 'viewer', 'guest'] as const
export type User = { id: number; username: string; role: typeof roles[number] }
export type SSH = { address: string; username: string; port: number; key_id: string; fingerprint: string }
export type Host = {
  id: string
  name: string
  kind: string
  observed_hostname: string | null
  status: 'online' | 'stale' | 'unavailable'
  last_contact: string | null
  summary?: Record<string, NumberValue>
  distribution?: string | null
  architecture?: string | null
  version?: string | null
  error?: string | null
  ssh?: SSH | null
}

type NumberValue = number | null
type Memory = { total_bytes: NumberValue; used_bytes: NumberValue; usage_percent: NumberValue; free_bytes?: NumberValue; available_bytes?: NumberValue }
type Interface = {
  type: string; is_up: boolean | null; mtu_bytes?: NumberValue; link_speed_mbps?: NumberValue
  mac_address?: string | null; ipv4_addresses?: string[]; ipv6_addresses?: string[]
  upload_bytes_per_second: NumberValue; download_bytes_per_second: NumberValue
  bytes_sent?: NumberValue; bytes_received?: NumberValue; packets_sent?: NumberValue; packets_received?: NumberValue
  errors_in?: NumberValue; errors_out?: NumberValue; drops_in?: NumberValue; drops_out?: NumberValue
}
type DiskRate = {
  read_bytes_per_second: NumberValue; write_bytes_per_second: NumberValue
  read_bytes?: NumberValue; write_bytes?: NumberValue; read_count?: NumberValue; write_count?: NumberValue
  read_time_ms?: NumberValue; write_time_ms?: NumberValue
}
type GPU = { bus: string; manufacturer?: string; model?: string; vendor_id?: string; device_id?: string; driver?: string }
export type Collectors = {
  cpu: { logical_cores: NumberValue; physical_cores?: NumberValue; load_average: Record<string, NumberValue>
    per_core_percent?: NumberValue[]; per_core_scaling_governor?: (string | null)[]
    per_core_frequency_mhz?: { current: NumberValue; min: NumberValue; max: NumberValue }[] | null } | null
  memory: { ram: Memory; swap: Memory } | null
  disk: {
    filesystems: (Memory & { mountpoint: string; device?: string; filesystem?: string; mount_options?: string })[]
    io: Record<string, DiskRate> | null
  } | null
  network: { interfaces: Record<string, Interface> | null } | null
  temperature: Record<string, { label: string; current_celsius: NumberValue; high_celsius?: NumberValue; critical_celsius?: NumberValue }[]> | null
  system: {
    distribution: string | null; os: string | null; kernel: string | null; architecture: string | null
    uptime_seconds: NumberValue; boot_time?: string; power_profile: { name: string; source?: string } | null
    hardware?: { cpu_model: string | null; manufacturer: string | null; model: string | null; gpus: GPU[] }
  } | null
}
export type Collector = keyof Collectors
export type Snapshot = {
  host: Host; summary: Record<string, NumberValue>; collectors?: Collectors; live_available: boolean; live_confirmed?: boolean | null; server_time: number
  sampling?: { mode?: 'idle' | 'live'; process_cpu_percent?: NumberValue; process_rss_bytes?: NumberValue }
  freshness: Record<Collector, {
    sampled_at?: string | null; interval_seconds?: NumberValue; actual_interval_seconds?: NumberValue; age_seconds: NumberValue
    status: 'current' | 'stale' | 'unavailable'; wall_ms?: NumberValue; cpu_ms?: NumberValue; throttle_reason?: string | null
  }>
}
// History times are epoch seconds; chart times are milliseconds.
export type Point = [time: number, average: NumberValue, min?: NumberValue, max?: NumberValue, coverage?: NumberValue, legacyAverage?: NumberValue]
export type History = { resolution_seconds: number; window_start: number; window_end: number; cursor: number | null
  replace_from: number | null; series: Record<string, Point[]> }
