"""Orchestration — fan a seed out across applicable transforms, stream as they finish."""
from __future__ import annotations

import asyncio
from typing import AsyncIterator

import httpx

from .registry import applicable, detect_kind
from .types import Context, Entity, TransformResult

# import transforms for their registration side effect
from . import transforms  # noqa: F401


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(follow_redirects=True, verify=True)


async def run_investigation(value: str, kind: str) -> AsyncIterator[dict]:
    value = value.strip()
    etype = detect_kind(value) if kind in ("auto", "", "seed") else kind
    seed = Entity(type="seed", label=value, value=value, source="input", seed=True)
    seed.id = "seed"
    seed.props = {"detected type": etype}
    yield {"event": "seed", "entity": seed.to_dict()}

    transforms_to_run = applicable(etype)
    if not transforms_to_run:
        yield {"event": "done", "sources": [], "entities_total": 0, "findings_total": 0}
        return

    ctx = Context()
    queried: list[str] = []
    total_entities = 0
    total_findings = 0

    async with _client() as http:
        ctx.http = http

        async def _wrap(t):
            try:
                res = await t.run(seed, ctx)
            except Exception:
                res = TransformResult()
            return t, res

        tasks = [asyncio.create_task(_wrap(t)) for t in transforms_to_run]
        for fut in asyncio.as_completed(tasks):
            t, res = await fut
            queried.append(t.source)
            total_entities += len(res.entities)
            total_findings += sum(len(e.findings) for e in res.entities)
            yield {
                "event": "batch",
                "source": t.source,
                "entities": [e.to_dict() for e in res.entities],
                "edges": [ed.to_dict() for ed in res.edges],
                "sources_queried": len(queried),
            }

    yield {
        "event": "done",
        "sources": queried,
        "entities_total": total_entities,
        "findings_total": total_findings,
    }


async def run_expand(entity: dict) -> TransformResult:
    inp = Entity(
        type=entity.get("type", "username"),
        label=entity.get("label", ""),
        value=entity.get("value", ""),
    )
    inp.id = entity.get("id", inp.id)
    agg = TransformResult()
    ctx = Context()
    async with _client() as http:
        ctx.http = http
        for t in applicable(inp.type):
            try:
                res = await t.run(inp, ctx)
            except Exception:
                continue
            agg.entities.extend(res.entities)
            agg.edges.extend(res.edges)
    return agg
