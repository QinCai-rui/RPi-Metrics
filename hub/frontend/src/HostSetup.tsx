import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CheckCircleIcon, XIcon } from '@phosphor-icons/react'
import { api, type Host, type SSH } from './api'
import { hostPath } from './routes'

type Key = { id: string; name: string; public_key: string }
type Target = { distribution: string; architecture: string; privilege: string; manager: string; python: string }
type Props = { host?: Host; allowLocal: boolean; close: () => void; onChange: () => void }
type Run = (message: string, action: () => Promise<void>) => void

function KeyPicker({ value, select, run }: { value: string; select: (id: string) => void; run: Run }) {
  const [keys, setKeys] = useState<Key[]>([])
  const [mode, setMode] = useState<'select' | 'generate' | 'import'>('select')
  const [copied, setCopied] = useState(false)
  const selected = keys.find(item => item.id === value)
  useEffect(() => {
    run('Loading SSH keys…', async () => {
      const items = await api<Key[]>('/admin/keys')
      setKeys(items)
      if (!items.length) setMode('generate')
    })
  }, [])
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const body = JSON.stringify(Object.fromEntries(new FormData(form)))
    // Keep imported secrets out of React state, even if validation fails.
    form.reset()
    run('Saving key…', async () => {
      const key = await api<Key>('/admin/keys', { method: 'POST', body })
      setKeys([...keys, key])
      select(key.id)
      setCopied(false)
      setMode('select')
    })
  }
  return <div className="key-picker">
    <div className="setup-actions"><h3>SSH key</h3>
      {(['select', 'generate', 'import'] as const).map((option, index) =>
        <button key={option} aria-pressed={mode === option} onClick={() => {
          if (mode !== option) {
            select('')
            setMode(option)
            setCopied(false)
          }
        }}>
          {['Saved', 'Generate', 'Import'][index]}</button>)}
    </div>
    {mode === 'select' ? <>
      <select aria-label="Saved SSH key" value={value} onChange={e => { select(e.target.value); setCopied(false) }}>
        <option value="">Select a key</option>
        {keys.map(key => <option key={key.id} value={key.id}>{key.name}</option>)}
      </select>
      {selected && <>
        <p>Add this public key to the SSH account’s <code>~/.ssh/authorized_keys</code> before testing.</p>
        <code className="key-block">{selected.public_key}</code>
        <div className="setup-actions">
          <button onClick={() => run('Copying…', async () => {
            if (!navigator.clipboard) throw new Error('Select the public key above to copy it manually.')
            await navigator.clipboard.writeText(selected.public_key)
            setCopied(true)
          })}>{copied ? 'Copied' : 'Copy public key'}</button>
          <button className="danger" onClick={() => {
            if (confirm(`Delete “${selected.name}” from the hub? You cannot recover this private key.`)) {
              run('Deleting key…', async () => {
                await api('/admin/keys/' + encodeURIComponent(selected.id), { method: 'DELETE' })
                setKeys(keys.filter(item => item.id !== selected.id))
                select('')
              })
            }
          }}>Delete key</button>
        </div>
      </>}
    </> : <form onSubmit={create} autoComplete="off">
      <label>Key name<input name="name" maxLength={100} required /></label>
      {mode === 'import' && !window.isSecureContext && <p className="notice">The connection to the hub is unencrypted. Use HTTPS or a local tunnel before sending a private key.</p>}
      {mode === 'import' && <label>Unencrypted private key<textarea name="private_key" required maxLength={32768} rows={4}
        autoComplete="off" autoCorrect="off" spellCheck={false} /></label>}
      <button disabled={mode === 'import' && !window.isSecureContext}>{mode === 'import' ? 'Import key' : 'Generate key'}</button>
    </form>}
  </div>
}

export function HostSetup({ host, allowLocal, close, onChange }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [local, setLocal] = useState(host?.kind === 'local')
  const [name, setName] = useState(host?.name ?? '')
  const [editing, setEditing] = useState(!host)
  const [connection, setConnection] = useState<SSH>(host?.ssh ?? {
    address: '', port: 22, username: '', key_id: '', fingerprint: '',
  })
  const [tested, setTested] = useState<Target | null>(null)
  const [saved, setSaved] = useState('')
  const [version, setVersion] = useState('')
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const progress = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  useEffect(() => {
    if (error || tested || connection.fingerprint || saved) progress.current?.scrollIntoView({ block: 'nearest' })
  }, [error, tested, connection.fingerprint, saved, pending])

  async function run(message: string, action: () => Promise<void>) {
    setPending(message)
    setError('')
    try {
      await action()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setPending('')
    }
  }
  function update(fields: Partial<SSH>) {
    setConnection({ ...connection, ...fields, fingerprint: '' })
    setTested(null)
    setError('')
  }
  const { address, port, username, key_id, fingerprint } = connection
  const changed = host?.ssh && host.ssh.fingerprint !== fingerprint
  function probe(event: FormEvent) {
    event.preventDefault()
    if (!key_id) return
    setTested(null)
    run('Reading host fingerprint…', async () => {
      const result = await api<{ fingerprint: string }>('/admin/probe', {
        method: 'POST', body: JSON.stringify({ address, port, username, key_id }),
      })
      setConnection({ ...connection, fingerprint: result.fingerprint })
    })
  }
  function test() {
    run('Testing SSH and inspecting Linux…', async () => {
      setTested(await api<Target>('/admin/test', { method: 'POST', body: JSON.stringify(connection) }))
    })
  }
  async function install(id: string) {
    setSaved(id)
    setPending('Installing dependencies, starting the agent and checking its version…')
    const result = await api<{ version: string }>(`/admin/hosts/${id}/install`, { method: 'POST' })
    setVersion(result.version)
    onChange()
  }
  function save(withAgent: boolean) {
    if (!name.trim() || (editing && !local && !tested)) return
    run('Saving host…', async () => {
      const result = await api<{ id: string }>(host ? '/admin/hosts/' + host.id : '/admin/hosts', {
        method: host ? 'PUT' : 'POST',
        body: JSON.stringify(local || !editing ? { name } : { name, ...connection }),
      })
      onChange()
      if (withAgent) await install(result.id)
      else close()
    })
  }
  return <dialog ref={dialog} className="host-setup" aria-labelledby="setup-title"
    onCancel={event => { event.preventDefault(); if (!pending) close() }}>
    <header><h2 id="setup-title">{host ? 'Manage ' + host.name : 'Add host'}</h2>
      <button aria-label="Close" disabled={!!pending} onClick={close}><XIcon /></button></header>
    {editing && !local && <ol className="setup-steps" aria-label="SSH setup">
      {['Connect', 'Verify', 'Save'].map((label, index) =>
        <li key={label} aria-current={index === (tested || saved ? 2 : fingerprint ? 1 : 0) ? 'step' : undefined}>
          {index + 1}. {label}
        </li>)}
    </ol>}
    <fieldset disabled={!!pending}>
      {saved ? <>
        <p className="verified"><CheckCircleIcon /> Host saved</p>
        {version ? <>
          <p className="verified"><CheckCircleIcon /> Agent {version} verified</p>
          <a href={hostPath(saved)}>Open host overview</a>
        </> : !pending && <button onClick={() => run('Retrying installation…', () => install(saved))}>Retry installation</button>}
      </> : <>
        {!host && allowLocal && <label>Connection<select value={local ? 'local' : 'ssh'} onChange={e => {
          setLocal(e.target.value === 'local')
          update({})
        }}><option value="ssh">SSH</option><option value="local">Local agent</option></select></label>}
        <label>Host name<input value={name} onChange={e => setName(e.target.value)} maxLength={100} required /></label>
        {local && <p>The hub will poll its configured loopback address. Start the standalone agent on the hub machine.</p>}
        {host && !local && !editing && <>
          <p>{username}@{address} on port {port}</p>
          <code className="key-block">{fingerprint}</code>
          {host.error && <p className="error">{host.error}</p>}
          <div className="setup-actions">
            <button onClick={() => { update({}); setEditing(true) }}>Configure SSH</button>
            <button onClick={() => run('Installing agent…', () => install(host.id))}>
              {host.version ? 'Update agent' : 'Install agent'}</button>
          </div>
        </>}
        {editing && !local ? <>
          <form id="connection" autoComplete="off" onSubmit={probe}>
            <div className="ssh-address"><label>Address<input required maxLength={253} value={address}
              onChange={e => update({ address: e.target.value.trim() })} placeholder="Hostname or IP" /></label>
              <label>Port<input required type="number" min={1} max={65535} value={port || ''}
                onChange={e => update({ port: Number(e.target.value) })} /></label></div>
            <label>SSH username<input required maxLength={64} value={username} onChange={e => update({ username: e.target.value.trim() })} /></label>
          </form>
          <KeyPicker value={key_id} select={key_id => update({ key_id })} run={run} />
          {!fingerprint ? <button className="primary" form="connection" disabled={!key_id}>Get fingerprint</button>
            : <section className="verify">
              <h3>Verify the host fingerprint</h3>
              {changed && <p className="notice">The fingerprint has changed. Stop unless you can independently confirm the new key.</p>}
              <code className="key-block">{fingerprint}</code>
              {!tested ? <>
                <p>Compare this SHA256 fingerprint with the host key shown by the server console or a trusted administrator.</p>
                <button className="primary" onClick={test}>Fingerprint matches, test SSH</button>
              </> : <>
                <p className="verified"><CheckCircleIcon /> SSH verified</p>
                <dl className="detail-rows">
                  {Object.entries({ System: tested.distribution, Architecture: tested.architecture,
                    Privileges: tested.privilege, 'Service manager': tested.manager, Python: tested.python })
                    .map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'Unknown'}</dd></div>)}
                </dl>
                {tested.manager.includes('detached') && <p className="notice">The agent runs in the background. After a reboot, run installation again to restart it.</p>}
                <p>Installation uses Python 3.11 or newer, venv or uv, and access to PyPI. Files go in the SSH account’s <code>~/.fleetmuster</code> directory.</p>
                {!name.trim() && <p>Enter a host name above to continue.</p>}
                <div className="setup-actions">
                  <button className="primary" disabled={!name.trim()} onClick={() => save(true)}>Save and install agent</button>
                  <button disabled={!name.trim()} onClick={() => save(false)}>Save only</button>
                </div>
              </>}
            </section>}
        </> : <div className="setup-actions">
          <button className="primary" disabled={!name.trim()} onClick={() => save(false)}>{host ? 'Save name' : 'Add local host'}</button>
          {host && <button className="danger" onClick={() => {
            if (confirm(`Remove “${host.name}” from monitoring? History will be archived. The agent will keep running.`)) {
              run('Removing host…', async () => {
                await api('/admin/hosts/' + host.id, { method: 'DELETE' })
                onChange()
                close()
              })
            }
          }}>Remove host</button>}
        </div>}
      </>}
    </fieldset>
    <div role="status" ref={progress}>
      {pending && <><progress aria-label={pending} /><p>{pending}</p></>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </dialog>
}
