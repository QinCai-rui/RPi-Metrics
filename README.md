# RPi Metrics

<p align="center">
  <img alt="Github top language" src="https://img.shields.io/github/languages/top/qincai-rui/rpi-metrics?color=56BEB8">

  <img alt="Github language count" src="https://img.shields.io/github/languages/count/qincai-rui/rpi-metrics?color=56BEB8">

  <img alt="Repository size" src="https://img.shields.io/github/repo-size/qincai-rui/rpi-metrics?color=56BEB8">

  <img alt="License" src="https://img.shields.io/github/license/qincai-rui/rpi-metrics?color=56BEB8">

  <!-- <img alt="Github issues" src="https://img.shields.io/github/issues/qincai-rui/rpi-metrics?color=56BEB8" /> -->

  <!-- <img alt="Github forks" src="https://img.shields.io/github/forks/qincai-rui/rpi-metrics?color=56BEB8" /> -->

  <!-- <img alt="Github stars" src="https://img.shields.io/github/stars/qincai-rui/rpi-metrics?color=56BEB8" /> -->
</p>

Welcome to the **RPi Metrics** project! You can monitor your Raspberry Pi's CPU usage, memory, disk space, temperature, and network traffic from the **fleetmuster** dashboard.

Run the [hub in Docker](#quick-installation), then [add Linux machines over SSH](#setting-up-the-agents-over-ssh). 

![Fleet dashboard showing six example Linux machines](docs/fleet.png)

Select a machine to see its current readings and history.

![Raspberry Pi overview with current readings and history](docs/overview.png)

*the charts show an hour of recorded CPU, memory, and network activity*

## Requirements

- **Dashboard server:** Linux, Git, Docker Engine, and Docker Compose v2 or newer.
- **Each monitored machine:** Linux, SSH access from the hub, Python 3.11 or newer, and either `uv` or `venv` with `pip`. 

## Quick Installation

Run these commands as a regular user with Docker access on the dashboard server:

```sh
git clone https://github.com/QinCai-rui/RPi-Metrics.git
cd RPi-Metrics/hub
mkdir -m 700 data
printf 'FLEETMUSTER_UID=%s\nFLEETMUSTER_GID=%s\n' "$(id -u)" "$(id -g)" >> .env
docker compose build
docker compose run --rm hub fleetmuster-hub init --hub-only
docker compose up -d
```

When prompted, create an administrator account with a strong password.

> [!NOTE]
> `--hub-only` starts with an empty fleet. You can add the Docker host itself over SSH.

Open <http://127.0.0.1:8080> and sign in.

## Setting Up the Agents over SSH

1. Open *Fleet -> Add host*. Enter a display name, the machine's hostname or IP address, SSH port, and username.
2. Choose *Generate key*. Append the displayed public key to `~/.ssh/authorized_keys` for that account on the node. The autoinstaller needs shell access and SSH forwarding to `127.0.0.1:7070`.
3. Choose *Get fingerprint*. Compare it with the fingerprints from a trusted terminal on the monitored machine (same as in SSH)
4. If a fingerprint matches, choose *Fingerprint matches, test SSH*, then *Save and install agent*. Check that the machine appears as **Online** in **Fleet**.

Repeat for each machine. The hub reads metrics through SSH. Port `7070` stays on loopback.

> [!NOTE]
> For the original Flask server and Raspberry Pi Pico client, see the [legacy RPi Metrics instructions](https://github.com/QinCai-rui/RPi-Metrics/tree/legacy#readme).

## Available API Endpoints

The [agent](agent/README.md) listens on `http://127.0.0.1:7070`.

- **GET /health**: Check that the agent is running.

    *Example Output:*

    ```json
    {"status": "ok"}
    ```

- **GET /api/v1/metrics**: Retrieve the latest system statistics.

    *Example Usage:*

    ```sh
    curl http://127.0.0.1:7070/api/v1/metrics
    ```

## Uninstallation

Simply bring down the Docker container. This removes the container only and keeps data. Remove agents and authorized SSH keys yourself separately.

## Contributing

Contributions are welcome! Please create an issue or fork the repository and submit a pull request for review.

## License

This project is licensed under the GPLv3 License. See the [LICENSE](LICENSE) file for details.
