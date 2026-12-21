# Fleetmuster agent metrics

Run the agent directly on the monitored machine to report its distribution
and mounted filesystems. The hub can still run in a container. An agent inside
a container sees its own OS and mounts, even with host networking. The dashboard
shows usage for the agent's root filesystem (`/`), including container roots.

Run from the repository root with `uvicorn agent.main:app`. The agent starts one
sampler per process, so run a single worker unless separate per-worker histories
are acceptable.

`GET /api/v1/metrics` returns the latest cached values, the agent `version` and
`agent_time` in Unix seconds. `timestamp` is the most
recent collection attempt, and `freshness` contains each collector's UTC
`sampled_at`, monotonic `age_seconds`, target `interval_seconds`, and
`actual_interval_seconds` between the last two collection attempts (null until
the second attempt). A failed
or unsupported measurement is `null`; CPU usage and I/O rates are also `null`
until a second counter reading. History is bounded in memory and is not persisted.

Intervals are configured with the `MetricsSampler(intervals=...)` constructor;
each collector takes an `(idle_seconds, active_seconds)` pair. Call
`app.state.sampler.set_active(True)` or `set_active(False)` to switch modes
without restarting. The hub requests a five-second live lease by sending the configured
activity token with its loopback metrics request. Temperature readings are grouped
by sensor name and sampled every two seconds while live, every minute when idle. The
system `power_profile` contains `name` and `source`, or is `null`; it is
independent of CPU frequency governors. `cpu.per_core_scaling_governor` lists
the governor for each logical CPU, with `null` when unavailable.

Run tests from the repository root:

```sh
uv run --with pytest --with fastapi --with psutil python -m pytest agent/tests
```
