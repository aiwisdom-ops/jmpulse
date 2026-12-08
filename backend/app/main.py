"""PULSE API — FastAPI application. Versioned REST at /api/v1; OpenAPI at /api/v1/openapi.json."""
from __future__ import annotations

import json
import logging
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from . import errors
from .config import get_settings
from .routers import activity, auth, book, calendar, carriers, groups, imports, me, metrics, misc, org, reports, users

API = "/api/v1"


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        d = {"level": record.levelname, "logger": record.name, "msg": record.getMessage()}
        for k in ("request_id", "method", "path", "status", "ms"):
            if hasattr(record, k):
                d[k] = getattr(record, k)
        return json.dumps(d)


def _logging() -> None:
    h = logging.StreamHandler()
    h.setFormatter(JsonFormatter())
    root = logging.getLogger("pulse")
    root.handlers[:] = [h]
    root.setLevel(logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    _logging()
    stop = None
    if get_settings().run_jobs:
        from .jobs import start_scheduler
        stop = start_scheduler()
    yield
    if stop:
        stop.set()


app = FastAPI(title="PULSE API", version="1.0.0", lifespan=lifespan,
              openapi_url=f"{API}/openapi.json", docs_url=f"{API}/docs", redoc_url=None)
errors.install(app)
app.add_middleware(CORSMiddleware, allow_origins=list(get_settings().cors_origins), allow_credentials=True,
                   allow_methods=["*"], allow_headers=["*"], expose_headers=["ETag", "X-Request-Id"])

access = logging.getLogger("pulse.access")


@app.middleware("http")
async def request_context(request: Request, call_next):
    rid = request.headers.get("x-request-id") or uuid.uuid4().hex
    request.state.request_id = rid
    t0 = time.perf_counter()
    response = await call_next(request)
    response.headers["X-Request-Id"] = rid
    response.headers.setdefault("Cache-Control", "no-store")
    response.headers["X-Content-Type-Options"] = "nosniff"
    access.info("request", extra={"request_id": rid, "method": request.method, "path": request.url.path,
                                  "status": response.status_code, "ms": round((time.perf_counter() - t0) * 1000, 1)})
    return response


for r in (auth.router, me.router, users.router, org.router, book.router, activity.router, calendar.router,
          metrics.router, reports.router, imports.router, misc.router, carriers.router, groups.router):
    app.include_router(r, prefix=API)


@app.get(f"{API}/health", tags=["misc"])
def health():
    return {"ok": True}
