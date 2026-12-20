# Standalone monitoring benchmark

Measured 2026-12-11 on an 8-logical-CPU Intel Core i5-1030NG7 MacBook Air
running Fedora 45. The agent ran natively; the hub ran in a rootless Podman
container (Python 3.12, host networking). Both builds started with separate
copies of the same pre-existing SQLite database. No Raspberry Pi, SD card or
synthetic host load was used, so these are measurements of this machine, not
predictions for other hardware.

For each build, an automated Chromium session waited 35 seconds, then sampled
an idle window with no dashboard open. It then opened an authenticated host
overview, waited another 35 seconds, and measured the actively viewed dashboard.
The baseline automatically entered its active mode. The updated dashboard used
**Start live** with the six-hour saved chart selected, to exercise both faster
polling and incremental history. Each window lasted about 181 seconds. Active
CPU/memory/network sampling was 5 seconds before, approximately 1 second after.

| Mode | Process | CPU, before → after (% of one logical core) | Median RSS, before → after (MiB) |
| --- | --- | ---: | ---: |
| Idle | Agent | 0.63 → 0.21 | 20.86 → 19.50 |
| Idle | Hub | 0.50 → 0.20 | 45.16 → 18.49 |
| Active | Agent | 0.98 → 0.53 | 21.64 → 19.75 |
| Active | Hub | 1.64 → 0.99 | 31.91 → 31.19 |

| Hub activity per window | Idle, before → after | Active, before → after |
| --- | ---: | ---: |
| Snapshot commits observed | 3 → 0 | 91 → 1 |
| Newly committed collector rows | 15 → 0 | 147 → 25 |
| Browser history requests | 0 → 0 | 18 → 3 |
| Browser history response bytes | 0 → 0 | 162,422 → 3,079 |
| All browser API requests | 0 → 0 | 107 → 183 |

CPU came from the change in `/proc/<pid>/stat` user and system ticks divided
by monotonic elapsed time; RSS was sampled from `/proc/<pid>/status` once per
second. Snapshot commits were counted from changes to the durable
`hosts.last_contact` value in the copied database. The updated zero-commit idle
window is one phase of a roughly five-minute batching cycle, not zero idle
writes over time. Response sizes came from the browser's actual requests.
Snapshot commits are not a physical disk-write or SD-card wear measurement.

The final browser test used the subsequent build with ARM identity handling,
zoom reset, history-cache reuse after tab switches, and legacy bucket fixes.
The timings above are the comparison run before those final fixes. These are
single before/after runs on an interactive desktop: use the measurements as a
sanity check, especially the variable RSS, not as performance guarantees.

## SSH polling on 2026-12-12

On fedora-t2mba, a fresh hub polling process read actual SSH agents for each
run. Each process used its own copy of the same preview database, waited for
every host to respond, renewed live sampling once per second, warmed up for
four seconds and measured the next 15 seconds. All agents confirmed live mode.

| Live SSH hosts | CPU (% of one logical core) | Final RSS (MiB) |
| ---: | ---: | ---: |
| 1 | 0.41 | 48.3 |
| 3 | 1.79 | 49.2 |
| 5 | 2.48 | 50.2 |

The first host was an ARM64 Cubie. The next two were x86-64 Debian containers
running under rootless Podman on fedora-t2mba. The final two were ARM64
Raspberry Pis. CPU is the change in process CPU time divided by elapsed time.
RSS comes from the process's Linux stat record. The measurement covers SSH,
snapshot processing and the polling scheduler. It excludes HTTP dashboard
requests, rendering, remote agent CPU and long-term database maintenance.
The short run and mixed host types limit what can be inferred for larger fleets.
