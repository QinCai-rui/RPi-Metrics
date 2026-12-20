FROM docker.io/library/python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
WORKDIR /app
COPY agent/requirements.txt ./agent/
RUN uv venv /opt/agent && uv pip install --python /opt/agent/bin/python -r agent/requirements.txt
COPY agent/__init__.py agent/main.py ./agent/
COPY agent/metrics/*.py ./agent/metrics/
USER 10001:10001
CMD ["/opt/agent/bin/python", "-m", "uvicorn", "agent.main:app", "--host", "127.0.0.1", "--port", "7070", "--no-proxy-headers", "--no-access-log"]
