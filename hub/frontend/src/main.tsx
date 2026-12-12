import { useCallback, useEffect, useState, type FormEvent, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { CaretRightIcon, HardDrivesIcon, IconContext, SignOutIcon, StackIcon, UsersIcon } from '@phosphor-icons/react'
import { Admin } from './Admin'
import { ApiError, api, type History, type Host, type Snapshot, type User } from './api'
import { duration, localTime } from './format'
import { HistoryCharts, HistoryRange } from './HistoryChart'
import { Readings } from './Readings'
import { appendLive, useHistoryWindow, useSavedHistory, type Range } from './history'
import { ResourceDetails, Sampling } from './Resources'
import { hostPath, resources, type Resource } from './routes'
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

const defaultRange: Range = { hours: 6 }
type Navigate = (path: string, replace?: boolean) => void
function follow(event: MouseEvent<HTMLAnchorElement>, navigate: Navigate) {
  if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault()
    navigate(event.currentTarget.pathname)
  }
}

function HostPanel({ host, resource, onError, onStatus, navigate }: {
  host: Host; resource: Resource; onError: (error: unknown) => void; onStatus: (host: Host) => void; navigate: Navigate
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [liveTrace, setLiveTrace] = useState<History | null>(null)
  const [live, setLive] = useState(false)
  const [liveRejected, setLiveRejected] = useState(false)
  const [trace, setTrace] = useState(false)
  const [range, setRange] = useState<Range>(defaultRange)
  const [beforeZoom, setBeforeZoom] = useState<Range | null>(null)
  const [metricsFailed, setMetricsFailed] = useState(false)
  const [visible, setVisible] = useState(() => !document.hidden)
  const path = hostPath(host.id)
  const confirmed = live && visible && !metricsFailed && snapshot?.live_confirmed === true
  const showingLive = live && trace
  const saved = useSavedHistory(path, range, visible && !showingLive, onError)
  useEffect(() => {
    const onVisibilityChange = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [])
  // Age the trace even when the hub stops answering or the tab is hidden.
  useEffect(() => {
    if (!live || snapshot?.live_confirmed === undefined) return
    const received = performance.now()
    const expiry = setInterval(() => {
      const now = snapshot.server_time + (performance.now() - received) / 1000
      setLiveTrace(previous => appendLive(previous, null, now))
    }, 2000)
    return () => clearInterval(expiry)
  }, [live, snapshot])
  useEffect(() => {
    if (!visible) return
    let timer: ReturnType<typeof setTimeout>
    const controller = new AbortController()
    async function refresh() {
      const started = performance.now()
      let failed = false
      try {
        const data = await api<Snapshot>(`${path}/metrics${live ? '/live' : ''}`, {
          signal: controller.signal, method: live ? 'POST' : 'GET',
        })
        if (controller.signal.aborted) return
        setSnapshot(data)
        onStatus(data.host)
        if (live) {
          if (!data.live_available || data.live_confirmed === false) {
            setLive(false)
            setLiveRejected(data.live_confirmed === false)
          } else {
            setLiveTrace(previous => appendLive(previous, data, data.server_time))
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return
        failed = true
        onError(error)
      }
      setMetricsFailed(failed)
      timer = setTimeout(refresh, Math.max(0, (failed ? 4000 : live ? 1000 : 15000) - (performance.now() - started)))
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [path, live, visible, onError, onStatus])
  const current = snapshot?.host ?? host
  const system = snapshot?.collectors?.system
  const metadata = [current.observed_hostname, system?.distribution ?? system?.os, system?.architecture].filter(Boolean)
  const history = showingLive ? liveTrace : saved.history
  const window = useHistoryWindow(history, range)
  const liveLabel = !visible && live ? 'Paused in background' : confirmed ? 'Updates about every second' : live ? 'Waiting for live sampling…' : snapshot?.live_available ? 'Live is off' : 'Live requires a shared activity token'
  const HeadingIcon = resources[resource].icon
  return <article className="host-panel">
    <header className="host-heading">
      <div><p className="eyebrow"><HeadingIcon /> {resource === 'overview' ? 'Host overview' : host.name}</p>
        <div className="host-title"><h1>{resource === 'overview' ? host.name : resources[resource].label}</h1><Status host={current} /></div>
        {metadata.length > 0 && <p className="host-meta">{metadata.join('  ·  ')}</p>}</div>
      <div className="host-controls"><div className="live-control"><small>{snapshot ? liveLabel : 'Connecting to agent'}</small>
        <button aria-pressed={live} type="button" className={live ? 'live-on' : ''} disabled={!snapshot?.live_available}
          onClick={() => { setLiveRejected(false); setLive(!live); setTrace(!live); setLiveTrace(null) }}>{live ? 'Stop live' : 'Start live'}</button></div>
        <p className="contact">{current.last_contact
          ? <time dateTime={current.last_contact} title={localTime(current.last_contact)}>Last contact {duration(Math.max(0, (Date.now() - Date.parse(current.last_contact)) / 1000))} ago</time>
          : 'No contact with the agent yet'}</p></div>
    </header>
    <nav className="resource-nav" aria-label="Host resources">{(Object.keys(resources) as Resource[]).map(key => {
      const { icon: Icon, label } = resources[key]
      return <a key={key} href={hostPath(host.id, key)} aria-current={resource === key ? 'page' : undefined}
        onClick={event => follow(event, navigate)}><Icon />{label}</a>
    })}</nav>
    {current.status === 'stale' && <p className="notice" role="status">Could not refresh metrics from the agent. Showing the last available readings.</p>}
    {liveRejected && <p className="notice" role="alert">The agent stayed in idle mode. Check that the agent and hub use the same activity token.</p>}
    {metricsFailed && <p className="error" role="alert">Could not refresh current readings. Retrying…</p>}
    <div className={`telemetry${resource !== 'overview' ? ' resource-telemetry' : ''}`}>
      {resource === 'overview' ? <Readings snapshot={snapshot} window={window} loading={!metricsFailed && !snapshot}
        live={confirmed} link={(key) => ({ href: hostPath(host.id, key), onClick: event => follow(event, navigate) })} /> :
        snapshot ? <ResourceDetails resource={resource} snapshot={snapshot} /> : !metricsFailed && <p role="status">Loading collector readings…</p>}
      <HistoryCharts resource={resource} history={history} window={window} failed={saved.failed} showingLive={showingLive}
        onZoom={showingLive ? undefined : (start, end) => { if (!beforeZoom) setBeforeZoom(range); setRange({ start, end }) }}>
        <HistoryRange range={range} window={window} onChange={next => { setBeforeZoom(null); setRange(next) }} live={live}
          showingLive={showingLive} onMode={setTrace}
          onReset={beforeZoom ? () => { setRange(beforeZoom); setBeforeZoom(null) } : undefined} />
      </HistoryCharts>
    </div>
    {snapshot && resource === 'overview' && <Sampling snapshot={snapshot} />}
  </article>
}

function Workspace({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [hosts, setHosts] = useState<Host[] | null>(null)
  const [pathname, setPathname] = useState(() => window.location.pathname)
  const navigate: Navigate = useCallback((path, replace = false) => {
    if (path === window.location.pathname) return
    if (replace) window.history.replaceState(null, '', path)
    else window.history.pushState(null, '', path)
    setPathname(path)
    if (!replace) window.scrollTo(0, 0)
  }, [])
  useEffect(() => {
    const reload = () => setPathname(window.location.pathname)
    window.addEventListener('popstate', reload)
    return () => window.removeEventListener('popstate', reload)
  }, [])
  const showAdmin = pathname === '/admin/users' && user.role === 'admin'
  const match = /^\/hosts\/([^/]+)(?:\/([^/]+))?\/?$/.exec(pathname)
  const requested = match?.[2] ?? 'overview'
  const resource = Object.hasOwn(resources, requested) ? requested as Resource : null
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
  const host = pathname === '/' ? hosts?.[0] : hosts?.find(item => encodeURIComponent(item.id) === match?.[1])
  useEffect(() => {
    if (pathname === '/' && host) navigate(hostPath(host.id), true)
  }, [pathname, host, navigate])
  const hostError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) onSignOut()
    if (err instanceof ApiError && err.status === 404) setRefreshKey(i => i + 1)
  }, [onSignOut])
  const updateStatus = useCallback((next: Host) => setHosts(items => {
    if (!items?.some(item => item.id === next.id && item.status !== next.status)) return items
    return items.map(item => item.id === next.id ? next : item)
  }), [])

  function selectHost(id: string) { navigate(hostPath(id)) }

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
          {hosts?.map(item => <a href={hostPath(item.id)} key={item.id} className={!showAdmin && item.id === host?.id ? 'selected' : ''}
            aria-current={!showAdmin && item.id === host?.id ? 'page' : undefined}
            onClick={event => follow(event, navigate)}><HardDrivesIcon /><span>{item.name}</span>
              <i className={'host-dot ' + item.status} aria-label={statusText[item.status]} /></a>)}
          {hosts?.length === 0 && <p>No hosts assigned</p>}</div>
          <label className={'host-select' + (!showAdmin ? ' selected' : '')}>
            <span>Hosts</span><select aria-label="Select host" value={showAdmin ? '' : host?.id ?? ''} onChange={event => selectHost(event.target.value)}>
              <option value="" disabled>{hosts?.length === 0 ? 'No hosts' : 'Select host'}</option>
              {hosts?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
          {user.role === 'admin' && <>
            <h2 className="admin-label">Administration</h2>
            <a href="/admin/users" className={showAdmin ? 'selected' : ''} aria-current={showAdmin ? 'page' : undefined}
              onClick={event => follow(event, navigate)}><UsersIcon />Manage users</a>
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
              : <>Hosts {host && <><CaretRightIcon /> <strong>{host.name}</strong>{resource && resource !== 'overview' && <><CaretRightIcon />{resources[resource].label}</>}</>}</>}
          </div>
          {error && <p className="error" role="alert">{error} <button onClick={() => setRefreshKey(i => i + 1)}>Retry</button></p>}
          {showAdmin ? <Admin onAccessChange={() => setRefreshKey(i => i + 1)} />
            : host && resource ? <HostPanel key={host.id} host={host} resource={resource} onError={hostError} onStatus={updateStatus} navigate={navigate} />
            : !error && <section className="workspace-empty">
              <span className="tile-icon"><StackIcon size={22} /></span>
              <h1>{!hosts ? 'Loading hosts…' : pathname === '/' ? 'No hosts assigned' : 'Page not available'}</h1>
              {hosts && <p>{pathname === '/' ? 'Hosts appear here once an administrator grants you access.' : 'Choose an available host from the workspace.'}</p>}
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
