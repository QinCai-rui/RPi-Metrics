import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { CaretRightIcon, HardDrivesIcon, IconContext, SignOutIcon, StackIcon, UsersIcon } from '@phosphor-icons/react'
import { Admin } from './Admin'
import { ApiError, api, type History, type Host, type Snapshot, type User } from './api'
import { duration, localTime } from './format'
import { HistoryCharts, HistoryRange } from './HistoryChart'
import { Collectors, Readings } from './Readings'
import { useHistoryWindow } from './history'
import { ThemePicker, ThemeProvider } from './Theme'
import './style.css'

const statusText: Record<Host['status'], string> = { online: 'Online', stale: 'Stale', unavailable: 'Unavailable' }

function Brand() {
  return <span className="brand"><span className="brand-mark"><HardDrivesIcon size={20} weight="bold" /></span>fleetmuster</span>
}

function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget))
    setPending(true)
    setError('')
    try {
      onLogin(await api<User>('/login', { method: 'POST', body: JSON.stringify(values) }))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setPending(false)
    }
  }
  return <main className="login">
    <Brand />
    <h1>Sign in to the Hub</h1>
    <form onSubmit={signIn}>
      <label>Username<input autoComplete="username" name="username" maxLength={64} required /></label>
      <label>Password<input autoComplete="current-password" name="password" type="password" required /></label>
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
    </form>
    <ThemePicker />
  </main>
}

function Status({ host }: { host: Host }) {
  return <span className={'host-status ' + host.status}>{statusText[host.status]}</span>
}

function HostPanel({ host, onError, onStatus }: { host: Host; onError: (error: unknown) => void; onStatus: (host: Host) => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [history, setHistory] = useState<History | null>(null)
  const [hours, setHours] = useState(6)
  const [metricsFailed, setMetricsFailed] = useState(false)
  const [historyFailed, setHistoryFailed] = useState(false)
  const [visible, setVisible] = useState(() => !document.hidden)
  useEffect(() => {
    const onVisibilityChange = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [])
  useEffect(() => {
    if (!visible) return
    let timer: ReturnType<typeof setTimeout>
    let nextHistory = 0
    const controller = new AbortController()
    const options = { signal: controller.signal }
    async function refresh() {
      const now = performance.now()
      const refreshHistory = now >= nextHistory
      if (refreshHistory) nextHistory = now + 10000
      const results = await Promise.allSettled([
        api<Snapshot>(`/hosts/${host.id}/metrics`, options),
        refreshHistory ? api<History>(`/hosts/${host.id}/history?hours=${hours}`, options) : null,
      ])
      if (controller.signal.aborted) return
      const [metrics, recent] = results
      setMetricsFailed(metrics.status === 'rejected')
      if (metrics.status === 'fulfilled') { setSnapshot(metrics.value); onStatus(metrics.value.host) }
      else onError(metrics.reason)
      if (refreshHistory) {
        setHistoryFailed(recent.status === 'rejected')
        if (recent.status === 'fulfilled') setHistory(recent.value)
        else onError(recent.reason)
      }
      timer = setTimeout(refresh, 2000)
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [host.id, hours, onError, onStatus, visible])
  const current = snapshot?.host ?? host
  const system = snapshot?.collectors?.system
  const metadata = [current.observed_hostname, system?.distribution ?? system?.os, system?.architecture].filter(Boolean)
  const window = useHistoryWindow(history, hours, snapshot)
  return <article className="host-panel">
    <header className="host-heading">
      <div>
        <div className="host-title"><h1>{host.name}</h1><Status host={current} /></div>
        {metadata.length > 0 && <p className="host-meta">{metadata.join('  ·  ')}</p>}</div>
      <div className="host-controls"><p className="contact">{current.last_contact
        ? <time dateTime={current.last_contact} title={localTime(current.last_contact)}>Last contact {duration(Math.max(0, (Date.now() - Date.parse(current.last_contact)) / 1000))} ago</time>
        : 'No contact with the agent yet'}</p>
        <HistoryRange hours={hours} onChange={value => { setHistory(null); setHistoryFailed(false); setHours(value) }} /></div>
    </header>
    {current.status === 'stale' && <p className="notice" role="status">Could not refresh metrics from the agent. Showing the last saved readings.</p>}
    {metricsFailed && <p className="error" role="alert">Could not refresh current readings. Retrying…</p>}
    <div className="telemetry"><Readings snapshot={snapshot} window={window} loading={!metricsFailed && !snapshot} />
      <HistoryCharts history={history} window={window} hours={hours} snapshot={snapshot} failed={historyFailed} /></div>
    {snapshot && <Collectors snapshot={snapshot} />}
    {history && <footer className="history-caption">{history.resolution === 'hour' ? 'Hourly averages' : 'Recorded samples'} · Last {hours < 48 ? `${hours} ${hours === 1 ? 'hour' : 'hours'}` : `${hours / 24} days`}</footer>}
  </article>
}

function Workspace({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [hosts, setHosts] = useState<Host[] | null>(null)
  const [selected, setSelected] = useState('')
  const [showAdmin, setShowAdmin] = useState(false)
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void api<Host[]>('/hosts', { signal: controller.signal }).then(data => {
      setHosts(data)
      setError('')
    }).catch(err => {
      if (controller.signal.aborted) return
      if (err instanceof ApiError && err.status === 401) onSignOut()
      else setError(err.message)
    })
    return () => controller.abort()
  }, [refreshKey, onSignOut])
  const host = hosts?.find(item => item.id === selected) ?? hosts?.[0]
  const hostError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) onSignOut()
    if (err instanceof ApiError && err.status === 404) setRefreshKey(i => i + 1)
  }, [onSignOut])
  const updateStatus = useCallback((next: Host) => setHosts(items => {
    if (!items?.some(item => item.id === next.id && item.status !== next.status)) return items
    return items.map(item => item.id === next.id ? next : item)
  }), [])

  function selectHost(id: string) { setSelected(id); setShowAdmin(false) }

  async function signOut() {
    try {
      await api('/logout', { method: 'POST' })
      onSignOut()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onSignOut()
      else setError((err as Error).message)
    }
  }

  return <>
    <a href="#main" className="skip-link">Skip to content</a>
    <div className="layout">
      <aside className="sidebar">
        <div className="sidebar-brand"><Brand /></div>
        <nav aria-label="Workspace">
          <div className="host-list"><h2>Hosts</h2>
          {hosts?.map(item => <button key={item.id} className={!showAdmin && item.id === host?.id ? 'selected' : ''}
            aria-current={!showAdmin && item.id === host?.id ? 'page' : undefined}
            onClick={() => selectHost(item.id)}><HardDrivesIcon /><span>{item.name}</span>
              <i className={'host-dot ' + item.status} aria-label={statusText[item.status]} /></button>)}
          {hosts?.length === 0 && <p>No hosts assigned</p>}</div>
          <label className={'host-select' + (!showAdmin ? ' selected' : '')}>
            <span>Hosts</span><select aria-label="Select host" value={showAdmin ? '' : host?.id ?? ''} onChange={event => selectHost(event.target.value)}>
              <option value="" disabled>{hosts?.length === 0 ? 'No hosts' : 'Select host'}</option>
              {hosts?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
          {user.role === 'admin' && <>
            <h2 className="admin-label">Administration</h2>
            <button className={showAdmin ? 'selected' : ''} aria-current={showAdmin ? 'page' : undefined}
              onClick={() => setShowAdmin(true)}><UsersIcon />Manage users</button>
          </>}
        </nav>
        <div className="sidebar-footer"><ThemePicker />
          <div className="account"><span className="avatar" aria-hidden="true">{user.username.slice(0, 1).toUpperCase()}</span>
            <div className="identity"><strong>{user.username}</strong><small>{user.role === 'admin' ? 'Administrator' : user.role}</small></div>
            <button type="button" aria-label="Sign out" title="Sign out" onClick={signOut}><SignOutIcon size={17} /></button>
          </div>
        </div>
      </aside>
      <main className="content" id="main" tabIndex={-1}>
          <div className="breadcrumb">
            {showAdmin ? <>Administration <CaretRightIcon /> <strong>Users</strong></>
              : <>Hosts {host && <><CaretRightIcon /> <strong>{host.name}</strong></>}</>}
          </div>
          {error && <p className="error" role="alert">{error} <button onClick={() => setRefreshKey(i => i + 1)}>Retry</button></p>}
          {showAdmin ? <Admin onAccessChange={() => setRefreshKey(i => i + 1)} />
            : host ? <HostPanel key={host.id} host={host} onError={hostError} onStatus={updateStatus} />
            : !error && <section className="workspace-empty">
              <span className="tile-icon"><StackIcon size={22} /></span>
              <h1>{hosts ? 'No hosts assigned' : 'Loading hosts…'}</h1>
              {hosts && <p>Hosts appear here once an administrator grants you access.</p>}
            </section>}
        </main>
    </div>
  </>
}

function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined)
  const [error, setError] = useState('')
  const session = useCallback(() => {
    setError('')
    void api<User>('/me').then(setUser).catch(err => {
      if (err instanceof ApiError && err.status === 401) setUser(null)
      else setError(err.message)
    })
  }, [])
  useEffect(session, [session])
  const signOut = useCallback(() => setUser(null), [])
  if (error) return <main className="login"><Brand /><p role="alert" className="error">{error}</p><button onClick={session}>Retry</button><ThemePicker /></main>
  if (user === undefined) return <main className="login"><p>Loading fleetmuster…</p></main>
  return user ? <Workspace user={user} onSignOut={signOut} /> : <Login onLogin={setUser} />
}

createRoot(document.getElementById('root')!).render(
  <IconContext.Provider value={{ size: '1em', 'aria-hidden': true }}><ThemeProvider><App /></ThemeProvider></IconContext.Provider>,
)
