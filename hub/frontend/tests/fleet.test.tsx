import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Fleet, filterHosts, highestReading } from '../src/Fleet'
import type { Host } from '../src/api'

function host(name: string, cpu: number | null, status: Host['status'] = 'online'): Host {
  return { name, id: name, status, kind: 'ssh', observed_hostname: name + '.internal',
    summary: { cpu_percent: cpu }, last_contact: null }
}
const hosts = [host('alpha', 97, 'stale'), host('beta', 0), host('charlie', null), host('delta', 15)]

test('fleet highlights ignore stale and missing readings but retain real zeros', () => {
  expect(highestReading(hosts, 'cpu_percent')).toEqual({ host: hosts[3], value: 15 })
  expect(highestReading(hosts.slice(0, 3), 'cpu_percent')).toEqual({ host: hosts[1], value: 0 })
  expect(highestReading(hosts, 'root_disk_percent')).toBeUndefined()
})

test('search narrows rows without hiding the fleet-wide peak or its resource link', () => {
  const html = renderToStaticMarkup(<Fleet hosts={hosts} admin follow={() => {}} onChange={() => {}}
    filters={{ query: 'beta', filter: 'online', sort: '' }} />)
  expect(html).toContain('href="/hosts/delta/cpu"')
  expect(html).not.toContain('data-host="delta"')
  expect(html).toContain('data-host="beta"')
  expect(html).toContain('Manage beta')
})

test('fleet search and sorting keep stale readings below current values and preserve source order', () => {
  expect(filterHosts(hosts, 'A.INTERNAL ', 'online', 'cpu_percent').map(h => h.name)).toEqual(['delta', 'beta'])
  expect(filterHosts(hosts, '', '', 'cpu_percent').map(h => h.name)).toEqual(['delta', 'beta', 'alpha', 'charlie'])
  expect(hosts[0].name).toBe('alpha')
})

test('resource links select their own host, and stale utilization is hidden', () => {
  const html = renderToStaticMarkup(<Fleet hosts={hosts} admin={false} follow={() => {}} onChange={() => {}} />)
  expect(html).toContain('href="/hosts/beta/cpu"')
  expect(html).toContain('href="/hosts/delta/memory"')
  expect(html).not.toContain('97%')
  expect(html).not.toContain('Add host')
  expect(html).not.toContain('Manage alpha')
})

test('hub-only administrators can start onboarding with an empty fleet', () => {
  const html = renderToStaticMarkup(<Fleet hosts={[]} admin follow={() => {}} onChange={() => {}} />)
  expect(html).toContain('Add host')
})
