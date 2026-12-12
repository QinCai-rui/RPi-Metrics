import { ArrowsDownUpIcon, CircuitryIcon, CpuIcon, HardDriveIcon, MemoryIcon, SquaresFourIcon } from '@phosphor-icons/react'

export const resources = {
  overview: { label: 'Overview', icon: SquaresFourIcon },
  cpu: { label: 'CPU', icon: CpuIcon },
  memory: { label: 'Memory', icon: MemoryIcon },
  storage: { label: 'Storage', icon: HardDriveIcon },
  network: { label: 'Network', icon: ArrowsDownUpIcon },
  hardware: { label: 'Hardware', icon: CircuitryIcon },
}
export type Resource = keyof typeof resources
export const hostPath = (id: string, resource: Resource = 'overview') => `/hosts/${encodeURIComponent(id)}${resource !== 'overview' ? `/${resource}` : ''}`
