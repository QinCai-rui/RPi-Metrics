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

> [!TIP]
> Have more than one Pi? You can [add other Linux machines over SSH](hub/README.md#add-a-linux-host) and monitor them all from one dashboard.

![Fleet dashboard showing six example Linux machines](docs/fleet.png)

Select a machine to see its current readings and history. **Root disk** shows usage for `/`. Open **Storage** to see the other mounted filesystems.

![Raspberry Pi overview with current readings and history](docs/overview.png)

The charts show an hour of recorded CPU, memory, and network activity

## Prerequisites

Ensure you have the following installed on your Raspberry Pi (or any other server):

- Python 3.11 or newer
- Git
- [uv](https://docs.astral.sh/uv/)
- [Bun](https://bun.sh/) or Docker Engine with Docker Compose

## Quick Installation

1. **Clone this repository:**

    ```sh
    git clone https://github.com/QinCai-rui/RPi-Metrics.git
    cd RPi-Metrics
    ```

2. **Start the agent** and leave it running:

    ```sh
    uv run --no-project --with-requirements agent/requirements.txt \
      python -m uvicorn agent.main:app --host 127.0.0.1 --port 7070
    ```

## Setting Up the Server

In a second terminal, open the `RPi-Metrics` directory. If you use Docker, follow the [Docker setup](hub/README.md#run-the-hub-in-docker) instead of the steps below.

1. **Build the dashboard:**

    ```sh
    cd hub/frontend
    bun install --frozen-lockfile
    bun run --bun build
    ```

2. **Create your administrator account** with a password of at least 12 characters:

    ```sh
    cd ../backend
    uv sync --locked --no-dev
    uv run --no-dev fleetmuster-hub init
    ```

3. **Run the server:**

    ```sh
    uv run --no-dev fleetmuster-hub serve
    ```

## Setting Up the Client

Open <http://127.0.0.1:8080> in a browser on the machine running the hub. Sign in and select **localhost** to see your Pi's metrics.

> [!NOTE]
> For the original Flask server and Raspberry Pi Pico client, see the [legacy RPi Metrics instructions](https://github.com/QinCai-rui/RPi-Metrics/tree/e12752cac566519a1428cd1d0ca8b116fdeb2bab#readme).

## Available API Endpoints

The [agent](agent/README.md) listens on `http://127.0.0.1:7070`.

- **GET /health**: Check that the agent is running.

    _Example Output:_

    ```json
    {"status": "ok"}
    ```

- **GET /api/v1/metrics**: Retrieve the latest system statistics.

    _Example Usage:_

    ```sh
    curl http://127.0.0.1:7070/api/v1/metrics
    ```

## Uninstallation

For the native setup above, press `Ctrl+C` in each terminal to stop the server and agent.

For Docker, run `docker compose down` from the `hub` directory. This keeps your accounts and metrics in the `hub-data` volume.

## Contributing

Contributions are welcome! Please create an issue or fork the repository and submit a pull request for review.

## License

This project is licensed under the GPLv3 License. See the [LICENSE](LICENSE) file for details.
