import { useEffect, useRef, useState, type MouseEventHandler } from 'react'
import { ArrowUpRightIcon, CpuIcon, GearSixIcon, HardDriveIcon, HardDrivesIcon, MagnifyingGlassIcon, MemoryIcon, PlusIcon, StackIcon } from '@phosphor-icons/react'
import type { Host } from './api'
import { duration, localTime, valueText } from './format'
import { HostSetup } from './HostSetup'
import { hostPath } from './routes'

export const statusText = { online: 'Online', stale: 'Stale', unavailable: 'Unavailable' }
export function Status({ host }: { host: Host }) {
  return <span className={'host-status ' + host.status}>{statusText[host.status]}</span>
}

const usage = [
  { key: 'cpu_percent', label: 'CPU', resource: 'cpu', tone: 'primary', icon: CpuIcon },
  { key: 'ram_percent', label: 'Memory', resource: 'memory', tone: 'memory', icon: MemoryIcon },
  { key: 'root_disk_percent', label: 'Root disk', resource: 'storage', tone: 'secondary', icon: HardDriveIcon },
] as const

export const defaultFilters = { query: '', filter: '', sort: '' }

export function highestReading(hosts: Host[], key: string) {
  let highest: { host: Host; value: number } | undefined
  for (const host of hosts) {
    const value = host.summary?.[key]
    if (host.status === 'online' && value != null && (!highest || value > highest.value)) highest = { host, value }
  }
  return highest
}

function Highlights({ hosts, follow }: Pick<Props, 'hosts' | 'follow'>) {
  const online = hosts.filter(item => item.status === 'online').length
  return <section className="highlights panel" aria-label="Fleet summary">
    <div className="availability">
      <h2><StackIcon /> Hosts online</h2>
      <strong>{online}<small> / {hosts.length}</small></strong>
      <div aria-hidden="true">{Object.keys(statusText).map(status =>
        <span key={status} className={status} style={{ flex: hosts.filter(item => item.status === status).length }} />)}</div>
    </div>
    {usage.map(({ key, label, tone, resource, icon: Icon }) => {
      const peak = highestReading(hosts, key)
      return <div key={key} className={'peak tone-' + tone}>
        <h2>Highest {label === 'CPU' ? label : label.toLowerCase()}</h2>
        <strong>{peak ? <>{valueText(peak.value, '')}<small>%</small></> : '—'}</strong>
        {peak ? <a href={hostPath(peak.host.id, resource)} onClick={follow}>
          <span>{peak.host.name}</span><ArrowUpRightIcon />
        </a> : <small>No readings</small>}
        <div className="dial" aria-hidden="true">
          <svg viewBox="0 0 60 60">
            <circle cx="30" cy="30" r="26" />
            <circle cx="30" cy="30" r="26" pathLength="100" strokeDasharray={`${Math.max(0, Math.min(100, peak?.value ?? 0))} 100`} />
          </svg><Icon />
        </div>
      </div>
    })}
  </section>
}

export function filterHosts(hosts: Host[], query: string, status: string, sort: string) {
  const term = query.trim().toLowerCase()
  const result = hosts.filter(host => (!status || host.status === status)
    && [host.name, host.observed_hostname, host.architecture, host.distribution, host.ssh?.address]
      .some(value => value?.toLowerCase().includes(term)))
  // Unknown or stale readings must never outrank a current measurement.
  function score(host: Host) {
    return host.status === 'online' ? host.summary?.[sort] ?? -1 : -1
  }
  return result.sort((a, b) => sort ? score(b) - score(a) : a.name.localeCompare(b.name, undefined, { numeric: true }))
}

type Props = {
  hosts: Host[]
  visibleHosts?: Set<string>
  admin: boolean
  follow: MouseEventHandler<HTMLAnchorElement>
  onChange: () => void
  filters?: typeof defaultFilters
  setFilters?: (next: typeof defaultFilters) => void
}

export function Fleet({ hosts, admin, follow, onChange, visibleHosts, filters = defaultFilters, setFilters }: Props) {
  const { query, filter, sort } = filters
  const [setup, setSetup] = useState<Host | 'new' | null>(null)
  const shown = filterHosts(hosts, query, filter, sort)
  const list = useRef<HTMLDivElement>(null)
  const membership = shown.map(host => host.id).join(',')
  useEffect(() => {
    if (!visibleHosts || !list.current) return
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.host!
        if (entry.isIntersecting) visibleHosts.add(id)
        else visibleHosts.delete(id)
      }
    })
    list.current.querySelectorAll('[data-host]').forEach(row => observer.observe(row))
    return () => { observer.disconnect(); visibleHosts.clear() }
  }, [membership, visibleHosts])
  return <section className="fleet">
    <header className="fleet-title">
      <h1>Fleet overview</h1>
      {admin && <button className="primary" onClick={() => setSetup('new')}><PlusIcon weight="bold" /> Add host</button>}
    </header>
    {hosts.length ? <>
      <Highlights hosts={hosts} follow={follow} />
      <div className="fleet-tools">
        <div className="fleet-tabs" role="group" aria-label="Filter by status">
          {Object.entries({ '': 'All', ...statusText }).map(([status, label]) =>
            <button key={status} aria-pressed={filter === status} onClick={() => setFilters?.({ ...filters, filter: status })}>
              {status && <i className={'host-dot ' + status} />}{label}
              <strong>{status ? hosts.filter(host => host.status === status).length : hosts.length}</strong>
            </button>)}
        </div>
        <label className="fleet-search"><MagnifyingGlassIcon />
          <input type="search" aria-label="Search hosts" placeholder="Search hosts" value={query} onChange={e => setFilters?.({ ...filters, query: e.target.value })} />
        </label>
        <select aria-label="Sort hosts" value={sort} onChange={e => setFilters?.({ ...filters, sort: e.target.value })}>
          <option value="">Name A–Z</option>
          {usage.map(({ key, label }) => <option key={key} value={key}>{label} ↓</option>)}
        </select>
      </div>
      <div ref={list} className={'panel fleet-list' + (admin ? ' editable' : '')}>
        <div className="fleet-row fleet-labels" aria-hidden="true">
          <span>Host</span><span>Status</span><span>System &amp; agent</span>
          {usage.map(({ label }) => <span key={label}>{label}</span>)}
          <span>Last contact</span>
        </div>
        {shown.map(host => <article className="fleet-row" data-host={host.id} key={host.id}>
          <div className="fleet-name">
            <HardDrivesIcon />
            <h2><a href={hostPath(host.id)} onClick={follow}>{host.name}</a></h2>
            {host.observed_hostname && host.observed_hostname !== host.name && <small>{host.observed_hostname}</small>}
          </div>
          <div title={host.last_contact ? 'Last contact ' + localTime(host.last_contact) : 'No contact yet'}><Status host={host} /></div>
          <div className="fleet-system">{host.distribution || host.architecture || '—'}
            <small>{[host.distribution && host.architecture, host.version && 'Agent ' + host.version].filter(Boolean).join(' · ')}</small>
          </div>
          {usage.map(({ key, label, resource, tone }) => {
            const value = host.status === 'online' ? host.summary?.[key] : null
            return <a key={key} className={'fleet-meter tone-' + tone} href={hostPath(host.id, resource)} onClick={follow}
              aria-label={host.name + ' ' + label + ' ' + valueText(value, '%')}>
              <small>{label}</small>
              {value == null ? '—' : valueText(value, '%')}
              <span className="meter"><span style={{ width: Math.min(100, Math.max(0, value ?? 0)) + '%' }} /></span>
            </a>
          })}
          <small className="last-seen">{host.last_contact
            ? <time dateTime={host.last_contact} title={localTime(host.last_contact)}>{duration(Math.max(0, (Date.now() - Date.parse(host.last_contact)) / 1000))} ago</time>
            : 'No contact'}</small>
          {admin && <button className="configure" title="Manage host" aria-label={'Manage ' + host.name}
            onClick={() => setSetup(host)}><GearSixIcon size={19} /></button>}
          {host.error && <p className="fleet-error">{host.error}</p>}
        </article>)}
        {!shown.length && <div className="fleet-empty"><p>No hosts match these filters.</p>
          <button onClick={() => setFilters?.(defaultFilters)}>Clear filters</button></div>}
      </div>
    </> : <div className="panel fleet-empty"><HardDrivesIcon size={42} /><h2>{admin ? 'Add your first host' : 'No hosts assigned'}</h2>
      <p>{admin ? 'Connect a Linux machine over SSH or monitor the hub’s local agent.' : 'Hosts appear here when an administrator grants access.'}</p></div>}
    {admin && setup && <HostSetup host={setup === 'new' ? undefined : setup}
      allowLocal={!hosts.some(host => host.kind === 'local')} onChange={onChange} close={() => setSetup(null)} />}
  </section>
}
