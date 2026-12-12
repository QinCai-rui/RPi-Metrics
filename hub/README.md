# fleetmuster standalone hub

Run the native agent and the hub on the same Linux machine. Open the dashboard at
http://127.0.0.1:8080. The dashboard reads the hub's saved metrics. If the agent
stops, the hub keeps the last readings, marks them stale, and retries.

To offer optional live mode, set the same
`FLEETMUSTER_ACTIVITY_TOKEN` in the agent and hub environments before starting
them. Generate a value with `openssl rand -hex 32`. Use a private shell
environment or a gitignored environment file. Compose reads the token from its
environment, so export it before running `docker compose up -d`. Then choose
**Start live** on a host. The dashboard waits for the agent to confirm live
sampling. If the agent stays idle, check that the two tokens match. Simply opening the dashboard does not speed up the agent.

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

Use Docker Engine and Docker Compose on Linux. Keep the native agent running.
From the repository root, run these commands.

```sh
cd hub
docker compose build
docker compose run --rm hub fleetmuster-hub init
docker compose up -d
```

Sign in at http://127.0.0.1:8080. The container uses Linux host networking to reach
the agent over loopback. The same Dockerfile builds for Linux AMD64 and ARM64.

To replace the container after an update, run `docker compose up -d --build`
from the same directory. Keep the Compose project name and the `hub-data`
volume. The hub stores the database and its WAL files in that volume. Removing
the volume with `docker compose down -v` deletes users, sessions, and metrics.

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
| `FLEETMUSTER_AGENT_URL` | `http://127.0.0.1:7070` | Native agent HTTP loopback origin |
| `FLEETMUSTER_BIND` | `127.0.0.1` | Hub listening address |
| `FLEETMUSTER_PORT` | `8080` | Hub listening port |
| `FLEETMUSTER_SECURE_COOKIE` | `0` | Set to `1` for HTTPS |
| `FLEETMUSTER_ACTIVITY_TOKEN` | Unset | Shared token that enables the **Start live** control |
| `FLEETMUSTER_DATA_DIR` | `$XDG_DATA_HOME/fleetmuster` or `~/.local/share/fleetmuster` | Native database directory. Docker uses `/data`. |
| `FLEETMUSTER_FRONTEND_DIR` | `hub/frontend/dist` for an editable native install | Directory containing the built dashboard. Docker uses `/app/frontend`. |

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

With live mode off, the hub polls every 60 seconds. When you choose **Start
live**, CPU, memory and network target one second, disk and temperature target 15
seconds, and system information stays at two minutes. Leaving the host page,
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

For a container, use the same operation against the persisted volume. Keep the
backup outside the container's writable layer. The hub applies migrations on
startup and preserves existing accounts, grants, sessions and recorded data,
subject to the usual history retention periods. Do not remove the data volume.

## Run the tests

Run these commands from the repository root.

```sh
uv run --project hub/backend --locked pytest hub/backend/tests
uv run --no-project --with-requirements agent/requirements.txt --with pytest python -m pytest agent/tests
```
