FROM docker.io/oven/bun:1.4 AS frontend
WORKDIR /frontend
COPY hub/frontend/package.json hub/frontend/bun.lock ./
RUN bun install --frozen-lockfile
COPY hub/frontend/index.html hub/frontend/tsconfig.json ./
COPY hub/frontend/src ./src
COPY hub/frontend/public ./public
RUN bun run --bun build

FROM docker.io/library/python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_PROJECT_ENVIRONMENT=/opt/fleetmuster \
    PATH="/opt/fleetmuster/bin:$PATH" \
    FLEETMUSTER_AGENT_DIR=/app/agent \
    FLEETMUSTER_DATA_DIR=/data \
    FLEETMUSTER_FRONTEND_DIR=/app/frontend
COPY hub/backend/pyproject.toml hub/backend/uv.lock ./
COPY hub/backend/fleetmuster_hub ./fleetmuster_hub
RUN uv sync --locked --no-dev --no-editable \
    && mkdir -m 700 /data \
    && touch /data/.fleetmuster \
    && chown -R 10001:10001 /data
COPY --from=frontend /frontend/dist ./frontend
COPY agent/__init__.py agent/main.py agent/requirements.txt ./agent/
COPY agent/metrics/*.py ./agent/metrics/
USER 10001:10001
CMD ["fleetmuster-hub", "serve"]
