import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeftIcon, CaretDownIcon, IconContext, PulseIcon, SignOutIcon, StackIcon, UsersIcon } from '@phosphor-icons/react'
import { Admin } from './Admin'
import { ApiError, api, type History, type Host, type Snapshot, type User } from './api'
import { Fleet, Status, defaultFilters } from './Fleet'
import { duration, localTime } from './format'
import { HistoryCharts, HistoryRange } from './HistoryChart'
import { Readings } from './Readings'
import { appendLive, useHistoryWindow, useSavedHistory, type Range } from './history'
import { ResourceDetails, Sampling } from './Resources'
import { hostPath, resources, type Resource } from './routes'
import { ThemePicker, ThemeProvider } from './Theme'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './style.css'
import './fleet.css'
import './classic.css'

function Brand() {
  return <span className="brand"><svg viewBox="0 0 32 32" width="34" height="34" aria-hidden="true">
    <rect width="32" height="32" rx="9" fill="var(--accent)" />
    <path fill="var(--on-accent)" d="M6 11l4-5h17l-4 5zm0 7 4-5h13l-4 5zm0 7 4-5h7l-4 5z" />
  </svg>fleetmuster</span>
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
    <h1>Sign in to your hub</h1>
    <form onSubmit={signIn}>
      <label>Username<input autoComplete="username" name="username" maxLength={64} required /></label>
      <label>Password<input autoComplete="current-password" name="password" type="password" required /></label>
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
    </form>
    <ThemePicker />
  </main>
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
  const liveRejected = snapshot?.live_confirmed === false
  const live = !!snapshot?.live_available && !liveRejected
  const [trace, setTrace] = useState(true)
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
      let delay = 1000
      try {
        const data = await api<Snapshot>(`${path}/metrics/live`, {
          signal: controller.signal, method: 'POST',
        })
        if (controller.signal.aborted) return
        setSnapshot(data)
        setMetricsFailed(false)
        onStatus(data.host)
        if (data.live_available) setLiveTrace(previous => appendLive(previous, data, data.server_time))
        if (!data.live_available || data.live_confirmed === false) delay = 15000
      } catch (error) {
        if (controller.signal.aborted) return
        delay = 4000
        setMetricsFailed(true)
        onError(error)
      }
      timer = setTimeout(refresh, Math.max(0, delay - (performance.now() - started)))
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [path, visible, onError, onStatus])
  const current = snapshot?.host ?? host
  const system = snapshot?.collectors?.system
  const metadata = [current.observed_hostname, system?.distribution ?? system?.os, system?.architecture, host.version && `Agent ${host.version}`].filter(Boolean)
  const history = showingLive ? liveTrace : saved.history
  const window = useHistoryWindow(history, range)
  const liveLabel = !visible ? 'Paused in background' : confirmed ? 'Sampling automatically'
    : current.status !== 'online' ? 'Waiting for agent' : liveRejected ? 'Agent is idle'
    : live ? 'Waiting for live sampling…' : 'Live requires a shared activity token'
  return <article className="host-panel">
    <header className="host-heading">
      <div>
        <div className="host-title"><h1>{host.name}</h1><Status host={current} /></div>
        {metadata.length > 0 && <p className="host-meta">{metadata.join('  ·  ')}</p>}</div>
      <div className="host-controls"><div className="live-control">
        {confirmed && <strong className="live-on"><PulseIcon weight="bold" /> Live</strong>}
        <small>{snapshot ? liveLabel : 'Connecting to agent'}</small></div>
        <p className="contact">{current.last_contact
          ? <time dateTime={current.last_contact} title={localTime(current.last_contact)}>Last contact {duration(Math.max(0, (Date.now() - Date.parse(current.last_contact)) / 1000))} ago</time>
          : 'No contact with the agent yet'}</p></div>
    </header>
    <nav className="resource-nav" aria-label="Host resources">{(Object.keys(resources) as Resource[]).map(key => {
      const { icon: Icon, label } = resources[key]
      return <a key={key} href={hostPath(host.id, key)} aria-current={resource === key ? 'page' : undefined}
        onClick={event => follow(event, navigate)}><Icon />{label}</a>
    })}</nav>
    {host.error && <p className="error" role="alert">{host.error}</p>}
    {current.status === 'stale' && <p className="notice" role="status">Could not refresh metrics from the agent. Showing the last available readings.</p>}
    {liveRejected && <p className="notice" role="alert">The agent stayed in idle mode. Check that the agent and hub use the same activity token.</p>}
    {metricsFailed && <p className="error" role="alert">Could not refresh current readings. Retrying…</p>}
    <div className={`telemetry${resource !== 'overview' ? ' resource-telemetry' : ''}`}>
      {resource === 'overview' && <Readings snapshot={snapshot} window={window} loading={!metricsFailed && !snapshot}
        live={confirmed} link={(key) => ({ href: hostPath(host.id, key), onClick: event => follow(event, navigate) })} />}
      <HistoryCharts resource={resource} history={history} window={window} failed={saved.failed} showingLive={showingLive}
        onZoom={showingLive ? undefined : (start, end) => { if (!beforeZoom) setBeforeZoom(range); setRange({ start, end }) }}>
        <HistoryRange range={range} window={window} onChange={next => { setBeforeZoom(null); setRange(next) }} live={live}
          showingLive={showingLive} onMode={setTrace}
          onReset={beforeZoom ? () => { setRange(beforeZoom); setBeforeZoom(null) } : undefined} />
      </HistoryCharts>
      {resource !== 'overview' && (snapshot ? <ResourceDetails resource={resource} snapshot={snapshot} />
        : !metricsFailed && <p role="status">Loading collector readings…</p>)}
    </div>
    {snapshot && resource === 'overview' && <Sampling snapshot={snapshot} />}
  </article>
}

function Workspace({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [hosts, setHosts] = useState<Host[] | null>(null)
  const [filters, setFilters] = useState(defaultFilters)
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
  const visibleHosts = useRef(new Set<string>())
  const [refreshKey, setRefreshKey] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let loading = false
    let nextFull = 0
    function refresh() {
      if (document.hidden || loading) return
      const ids = pathname === '/' ? Array.from(visibleHosts.current).slice(0, 128) : []
      if (!ids.length && performance.now() < nextFull) { timer = setTimeout(refresh, 1000); return }
      loading = true
      const partial = ids.length > 0 && performance.now() < nextFull
      const request = partial
        ? api<Host[]>('/hosts/live', { signal: controller.signal, method: 'POST', body: JSON.stringify(ids) })
        : api<Host[]>('/hosts', { signal: controller.signal })
      void request.then(data => {
        if (controller.signal.aborted) return
        if (partial) {
          // A missing requested ID means the grant was revoked or the host was removed.
          const updates = new Map(data.map(host => [host.id, host]))
          const removed = new Set(ids.filter(id => !updates.has(id)))
          setHosts(items => items?.filter(item => !removed.has(item.id)).map(item => updates.get(item.id) ?? item) ?? null)
        } else {
          nextFull = performance.now() + 15000
          setHosts(data)
        }
        setError('')
      }).catch(err => {
        if (controller.signal.aborted) return
        if (err instanceof ApiError && err.status === 401) onSignOut()
        else setError(err.message)
      }).finally(() => {
        loading = false
        if (!controller.signal.aborted) timer = setTimeout(refresh, pathname === '/' ? 1000 : 60000)
      })
    }
    refresh()
    function resume() {
      nextFull = 0
      clearTimeout(timer)
      refresh()
    }
    document.addEventListener('visibilitychange', resume)
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [refreshKey, onSignOut, pathname])
  const host = hosts?.find(item => encodeURIComponent(item.id) === match?.[1])
  const hostError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) onSignOut()
    if (err instanceof ApiError && err.status === 404) setRefreshKey(i => i + 1)
  }, [onSignOut])
  const updateStatus = useCallback((next: Host) => setHosts(items => {
    if (!items?.some(item => item.id === next.id && item.status !== next.status)) return items
    return items.map(item => item.id === next.id ? { ...item, status: next.status } : item)
  }), [])

  useEffect(() => {
    document.title = `${showAdmin ? 'Manage users' : host && resource ? `${host.name} · ${resources[resource].label}` : 'Fleet'} | fleetmuster`
    return () => { document.title = 'fleetmuster' }
  }, [showAdmin, host?.name, resource])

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
      <header className="masthead"><div className="topbar">
        <a href="/" onClick={event => follow(event, navigate)}><Brand /></a>
        <nav aria-label="Workspace">
          <a href="/" className={showAdmin ? '' : 'selected'} aria-current={pathname === '/' ? 'page' : undefined}
            onClick={event => follow(event, navigate)}><StackIcon />Fleet</a>
          {user.role === 'admin' &&
            <a href="/admin/users" className={showAdmin ? 'selected' : ''} aria-current={showAdmin ? 'page' : undefined}
              onClick={event => follow(event, navigate)}><UsersIcon />Users</a>}
        </nav>
        <ThemePicker />
          <div className="account"><span className="avatar" aria-hidden="true">{user.username.slice(0, 1).toUpperCase()}</span>
            <div className="identity"><strong>{user.username}</strong><small>{user.role === 'admin' ? 'Administrator' : user.role}</small></div>
            <button type="button" aria-label="Sign out" title="Sign out" onClick={signOut}><SignOutIcon size={17} /></button>
          </div>
      </div></header>
      <main className="content" id="main" tabIndex={-1}>
          {pathname !== '/' && !showAdmin && <div className="host-switch">
            <a href="/" onClick={event => follow(event, navigate)}><ArrowLeftIcon /> Back to fleet</a>
            {hosts && hosts.length > 1 && <label>Switch host <CaretDownIcon />
              <select aria-label="Switch host" value={host?.id ?? ''} onChange={event => navigate(hostPath(event.target.value, resource ?? 'overview'))}>
                <option value="" disabled>Select host</option>
                {hosts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>}
          </div>}
          {error && <p className="error" role="alert">{error} <button onClick={() => setRefreshKey(i => i + 1)}>Retry</button></p>}
          {showAdmin ? <Admin onAccessChange={() => setRefreshKey(i => i + 1)} />
            : pathname === '/' && hosts ? <Fleet hosts={hosts} visibleHosts={visibleHosts.current} admin={user.role === 'admin'}
                filters={filters} setFilters={setFilters}
                follow={event => follow(event, navigate)} onChange={() => setRefreshKey(i => i + 1)} />
            : host && resource ? <HostPanel key={host.id} host={host} resource={resource} onError={hostError} onStatus={updateStatus} navigate={navigate} />
            : !error && <section className="workspace-empty">
              <span className="tile-icon"><StackIcon size={22} /></span>
              <h1>{!hosts ? 'Loading hosts…' : 'Page not available'}</h1>
              {hosts && <p>Choose an available host from the workspace.</p>}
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
