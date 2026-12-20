import asyncio
import hmac
import json
import os
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response

from agent.metrics.sampler import MetricsSampler


@asynccontextmanager
async def lifespan(app: FastAPI):
    sampler = MetricsSampler()
    app.state.sampler = sampler
    app.state.activity_token = os.environ.get("FLEETMUSTER_ACTIVITY_TOKEN", "").encode()
    sampler.start()
    try:
        yield
    finally:
        await asyncio.to_thread(sampler.stop)


app = FastAPI(title="fleetmuster Agent", version="1.1.1", lifespan=lifespan)


@app.get("/health")
def health():
    return {"status": "ok"}


def get_metrics(request: Request):
    sampler = request.app.state.sampler
    token = getattr(request.app.state, "activity_token", b"")
    if (token and request.client and request.client.host in {"127.0.0.1", "::1"}
            and hmac.compare_digest(request.headers.get("X-Fleetmuster-Activity", "").encode(), token)):
        sampler.keep_active(seconds=5)
    return sampler.snapshot()


@app.get("/api/v1/metrics")
async def metrics(request: Request):
    return Response(json.dumps(dict(get_metrics(request), version=app.version, agent_time=time.time()), separators=(",", ":"), allow_nan=False),
                    media_type="application/json", headers={"Cache-Control": "no-store"})
