# fleetmuster hub

Start with [Docker Compose](#run-the-hub-in-docker), then [add Linux hosts over SSH](#add-a-linux-host).
The hub can run without a local agent. For a standalone installation, start
the native agent first and omit `--hub-only` during initialization.

Open the dashboard at
http://127.0.0.1:8080. The dashboard reads the hub's saved metrics. If the agent
stops, the hub keeps the last readings, marks them stale, and retries.

To enable automatic live sampling on the standalone agent, set the same
`FLEETMUSTER_ACTIVITY_TOKEN` in the agent and hub environments before starting
them. Generate a value with `openssl rand -hex 32`. Use a private shell
environment or a gitignored environment file. Compose reads the token from its
environment, so export it before running `docker compose up -d`. The dashboard starts live
sampling automatically. If the agent stays idle, check that the two tokens match.
SSH installation sets the token automatically.

## Add a Linux host

1. Sign in as an administrator and choose **Fleet → Add host**. Enter a unique
   address and SSH port reachable from the hub, a display name, and an account.
   Use a dedicated, unprivileged account where possible. The installer also
   works under a root login without requesting privilege escalation. The hub
   ignores local SSH aliases, agent sockets, proxy commands and config files.
2. Generate an Ed25519 key or import an unencrypted software private key over
   HTTPS or loopback. Prefer a separate key per host. Append its public key to
   the account’s `~/.ssh/authorized_keys`. The account needs shell access for
   installation and local TCP forwarding to `127.0.0.1:7070`. For OpenSSH, a
   suitable public key line begins with
   `restrict,port-forwarding,permitopen="127.0.0.1:7070" ssh-ed25519 …`.
   Anyone with the private key can still run commands as that account.
3. Choose **Get fingerprint**. Compare the SHA256 value with the host keys
   obtained through a trusted console or an existing verified channel. Run
   `for key in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$key"; done`
   there. The server may offer multiple algorithms. If no value matches, stop.
   The hub checks the pin before authentication on every new connection.
4. Test SSH, review the operating system, account and Python details, then
   choose **Save and install agent**. The target needs Python 3.11+, uv or venv
   with pip support, access to a package index, a writable home and a free
   loopback port 7070. The installer sends the bundled sources and an individual
   live token on SSH stdin. It prepares a private environment under
   `~/.fleetmuster`, checks startup and attempts rollback on failure. It never
   installs OS packages. Use **Save only** for a compatible existing agent.
   Live mode requires the per-host token set during managed installation.
5. Use the gear beside a host for renaming, reconfiguration, removal and
   manual updates. Verify a changed key independently before accepting it.
   Editing keeps grants and history, so add a separate host for a new machine.
   Removal archives history, drops grants and connection settings, and leaves
   the remote installation and authorized key intact. Revoke unused keys on the
   target as well as in the hub.

The installer uses a systemd user service when available. Startup after logout
or reboot follows the account’s existing linger policy. Otherwise the agent
runs detached. Run installation again to restart it after reboot. Replacing a
running detached process requires Linux pidfd support. Repeating an unchanged,
healthy install leaves its process running. SSH agents report a 1.x version
and collector ages. The hub uses these ages to place samples on its own clock,
deduplicates repeated collector timestamps and reuses an authenticated SSH
connection per host. Failed hosts retry independently with backoff up to five
minutes. Only assigned administrators see SSH settings and connection errors.
SSH keys are shared among hub administrators. Treat all admins as trusted.

## Start the native agent

From the repository root, start the agent and leave it running.

```sh
uv run --no-project --with-requirements agent/requirements.txt \
  python -m uvicorn agent.main:app --host 127.0.0.1 --port 7070
```

In another terminal, check that the agent is ready.

```sh
curl --fail http://127.0.0.1:7070/health
```

## Run the hub natively

Install [uv](https://docs.astral.sh/uv/) and [Bun](https://bun.sh/). From the
repository root, build the dashboard, then initialize the hub.

```sh
cd hub/frontend
bun install --frozen-lockfile
bun run --bun build
cd ../backend
uv sync --locked --no-dev
uv run --no-dev fleetmuster-hub init
uv run --no-dev fleetmuster-hub serve
```

Enter a username and password when prompted. Use at least 12 characters for the
password. Sign in at http://127.0.0.1:8080. The hub adds `localhost` to the first
admin's host list. If you run `init` again, it keeps the existing account and host.

## Run the hub in Docker

Use Docker Engine and Docker Compose on Linux AMD64 or ARM64. For a new
installation, run these commands from the repository root as a regular user
with Docker access. For an existing named volume, [migrate first](#move-from-the-hub-data-volume).

```sh
cd hub
mkdir -m 700 data
printf 'FLEETMUSTER_UID=%s\nFLEETMUSTER_GID=%s\n' "$(id -u)" "$(id -g)" >> .env
docker compose build
docker compose run --rm hub fleetmuster-hub init --hub-only
docker compose up -d
```

Sign in at http://127.0.0.1:8080 and choose **Fleet → Add host**. The container
uses Linux host networking. Compose runs the hub with your user and group IDs
and bind-mounts `hub/data/` at `/data`. This directory holds the database and
the default encryption key. Keep it private.

To update, [back up your data](#durable-history-and-upgrades), then run
`docker compose up -d --build` from `hub/`. Keep `data/` and `.env` in place.

### Move from the hub-data volume

If your old Compose setup uses the `hub-data` named volume, run the following
from `hub/` **before replacing the old container**. Stop if `data/` already
exists. Keep any existing `FLEETMUSTER_MASTER_KEY` setting.

```sh
mkdir -m 700 data
docker compose stop hub
docker compose cp hub:/data/. ./data/
chmod 700 data
printf 'FLEETMUSTER_UID=%s\nFLEETMUSTER_GID=%s\n' "$(id -u)" "$(id -g)" >> .env
```

Check that `data/hub.sqlite3` exists and that you own the copied files.
If the hub generated `master.key`, check that `data/master.key` has mode
`0600`. With the new Compose file, run `docker compose up -d --build`.
Verify your accounts, hosts, and history before retiring the old volume.

## Grant access or reset an admin password

As an admin, open **Manage users**, create a user, and select the hosts they can
see under **Host access**. An admin account also needs a host grant to read that
host's metrics. Operators and viewers have read access to their assigned hosts.
Guests can read aggregate metrics and history, with host identifiers such as
the observed hostname and network interface names omitted.

Reset an admin password from the machine running the hub. This signs the
account out of all browsers. Use the same data directory or Compose project name
you used during setup.

```sh
# Native, from hub/backend
uv run --no-dev fleetmuster-hub reset-password USERNAME

# Docker, from hub
docker compose run --rm hub fleetmuster-hub reset-password USERNAME
```

## Settings

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `FLEETMUSTER_MASTER_KEY` | Private `master.key` in the data directory | Optional external Fernet key for SSH keys and remote activity tokens. Set before adding keys. |
| `FLEETMUSTER_AGENT_DIR` | Repository `agent/` | Agent sources for remote installs. Docker bundles them under `/app/agent`. |
| `FLEETMUSTER_AGENT_URL` | `http://127.0.0.1:7070` | Native agent HTTP loopback origin |
| `FLEETMUSTER_BIND` | `127.0.0.1` | Hub listening address |
| `FLEETMUSTER_PORT` | `8080` | Hub listening port |
| `FLEETMUSTER_SECURE_COOKIE` | `0` | Set to `1` for HTTPS |
| `FLEETMUSTER_ACTIVITY_TOKEN` | Unset | Shared token for automatic standalone live sampling |
| `FLEETMUSTER_DATA_DIR` | `$XDG_DATA_HOME/fleetmuster` or `~/.local/share/fleetmuster` | Native database directory. Docker uses `/data`. |
| `FLEETMUSTER_FRONTEND_DIR` | `hub/frontend/dist` for an editable native install | Directory containing the built dashboard. Docker uses `/app/frontend`. |

Back up the master key securely and separately from SQLite. Losing it prevents
SSH access. A complete copy of the default data directory contains both the key
and ciphertext. Protect volume permissions and backups accordingly. To supply
an external key, generate it with
`uv run python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`
from the backend directory and provide it through a protected environment.

For network access, keep the hub bound to `127.0.0.1` and run an HTTPS reverse
proxy on the same machine. Forward all paths to `http://127.0.0.1:8080` and
overwrite `X-Forwarded-For` with the client's address. Set
`FLEETMUSTER_SECURE_COOKIE=1` for the hub and use the HTTPS address to sign in.
Keep the agent on loopback.

## Monitor a host

Bookmark a host overview or a CPU, Memory, Storage, Network or Hardware page.
The overview shows collection health, including the agent's CPU and resident
memory and each collector's last wall time, CPU time, actual interval and any
throttle reason. Backoff is based on sustained collector CPU cost, not host load.
Hardware identity comes from Linux CPU information, DMI or device tree, PCI and
DRM. Names depend on what the OS exposes, including its local PCI ID database.
Restart the agent to refresh cached hardware identity after a hardware change.

Charts offer presets and custom local dates. Drag across a saved chart or use
**Zoom in** on touch or keyboard. Use arrow keys on a chart or open **Inspect
readings** and move its slider to see an individual reading or bucket.

The hub polls idle hosts every 60 seconds. Opening the dashboard automatically
activates live sampling for visible fleet rows or the selected host. Switching
to saved history keeps current readings live. During live sampling, CPU, memory
and network target one second, temperature targets two seconds, disk targets 15
seconds, and system information stays at two minutes. Scrolling a host out of view,
hiding the tab or closing the browser stops renewing the live lease. The agent
returns to normal sampling within about 9 seconds. The **Live trace** keeps the
last two minutes in the tab; it is not written to SQLite. The guest view shows
aggregate metrics and does not expose hardware, interface details or agent
process diagnostics.

## Durable history and upgrades

The hub takes durable observations about once a minute in both modes. It saves
one snapshot on startup, then commits up to five observations together and
flushes on clean shutdown. Saved history can lag by up to about five minutes
under normal operation; an unclean exit can lose that uncommitted batch.

CPU and network history use counter differences between durable observations,
not the last one-second reading. Gauges use the endpoint value as an estimate
for the elapsed interval. Buckets report minimum, maximum, time-weighted average
and measured coverage, without filling long gaps. Min/max describe recorded
observations, not all transient live peaks. Short windows use 1-minute buckets,
then 5- or 15-minute buckets; longer windows use 1- or 6-hour buckets. Raw
observations are retained for 7 days, hourly rollups for 90. Old hourly windows
are aligned to stored buckets. Older count-only buckets are marked as legacy
averages because their durations and extrema were never recorded. If the upgrade
splits an hour, an open circle shows the old average alongside the new weighted
average. **Inspect readings** lists both separately. Network totals
exclude loopback and virtual interfaces; the Network page lists them separately.

Before upgrading an existing installation, back up `hub.sqlite3` with SQLite's
backup operation, which includes committed data even in WAL mode. For example,
from the native data directory:

```sh
umask 077
sqlite3 hub.sqlite3 '.backup hub-before-upgrade.sqlite3'
```

For Docker, run the same backup from `hub/data/`. Store a protected copy
of the backup and `master.key` (or the external key) outside the checkout.
The hub applies migrations on
startup and preserves existing accounts, grants, sessions and recorded data,
subject to the usual history retention periods. Do not remove the data volume.

## Run the tests

Run these commands from the repository root.

```sh
(cd hub/frontend && bun install --frozen-lockfile && bun test && bun run --bun build)
uv run --project hub/backend --locked pytest hub/backend/tests
uv run --no-project --with-requirements agent/requirements.txt --with pytest python -m pytest agent/tests
```
