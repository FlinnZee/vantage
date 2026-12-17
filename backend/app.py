"""Vantage OSINT backend — FastAPI, SSE streaming, keyless free sources."""
from __future__ import annotations

import json

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from engine.registry import REGISTRY, detect_kind
from engine.runner import run_expand, run_investigation

app = FastAPI(title="Vantage OSINT", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5123", "http://127.0.0.1:5123", "*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


@app.get("/health")
async def health():
    return {"ok": True, "transforms": len(REGISTRY)}


@app.get("/sources")
async def sources():
    out: dict[str, list[str]] = {}
    for t in REGISTRY:
        out.setdefault(t.source, [])
        for a in sorted(t.accepts):
            if a not in out[t.source]:
                out[t.source].append(a)
    return {"sources": [{"name": k, "accepts": v} for k, v in out.items()]}


@app.get("/investigate")
async def investigate(value: str, kind: str = "auto"):
    async def gen():
        async for ev in run_investigation(value, kind):
            yield _sse(ev)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/detect")
async def detect(value: str):
    return {"kind": detect_kind(value.strip())}


class ExpandBody(BaseModel):
    id: str
    type: str
    label: str = ""
    value: str = ""


@app.post("/expand")
async def expand(body: ExpandBody):
    res = await run_expand(body.model_dump())
    return {
        "entities": [e.to_dict() for e in res.entities],
        "edges": [ed.to_dict() for ed in res.edges],
    }
