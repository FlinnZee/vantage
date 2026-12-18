"""Vantage backend by dr.v0id: the local HTTP API the desktop app talks to.

It listens on 127.0.0.1 only and every request has to pass three checks, in
this order:
  1. HostGuard   the Host header names this server (stops DNS rebinding)
  2. CORS        only the app's own origins may read responses; preflights
                 are answered here, before the token check, because browsers
                 never send custom headers on a preflight. DELETE is only
                 offered on /keys/{name}, the one place the API has it
  3. TokenGuard  X-Vantage-Token matches the token this process was started with
"""
from __future__ import annotations

import asyncio
import contextlib
import hmac
import json
from collections.abc import AsyncIterator, Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

import engine.transforms  # noqa: F401  registers every source
from engine import __version__, credentials, data_updates, resolver, tor
from engine.detect import canonical_value, detect_kind, validate
from engine.ids import entity_id, js_trim
from engine.images import ImageError
from engine.registry import ENS_SKIP, REGISTRY, Transform, keys_missing
from engine.release import ReleaseError
from engine.runner import Run
from engine.service import Engine, ResolverFactory, UnknownSource
from engine.settings import SettingsError, SettingsSaveError, SettingsStore
from engine.types import ENTITY_TYPES, INPUT_KINDS, SEARCHABLE, Entity

APP_ORIGINS = ("tauri://localhost", "http://tauri.localhost", "https://tauri.localhost")
DEV_ORIGINS = ("http://localhost:5123", "http://127.0.0.1:5123")
TOKEN_HEADER = "X-Vantage-Token"
MAX_BODY = 64 * 1024


@dataclass(frozen=True)
class AppConfig:
    token: str
    port: int = 8765
    dev_origins: bool = False
    data_dir: Path | None = None

    @property
    def origins(self) -> list[str]:
        return [*APP_ORIGINS, *(DEV_ORIGINS if self.dev_origins else ())]


class InputError(ValueError):
    """A request that is well formed but asks for something Vantage cannot look up."""


# ---------------------------------------------------------------- guards
async def _reject(send: Send, status: int, message: str) -> None:
    body = json.dumps({"detail": message}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
        }
    )
    await send({"type": "http.response.body", "body": body})


class HostGuard:
    """Only answer requests addressed to this server by its loopback name and port."""

    def __init__(self, app: ASGIApp, port: int):
        self.app = app
        self.allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            host = Headers(scope=scope).get("host", "").lower()
            if host not in self.allowed:
                await _reject(send, 400, "Unexpected Host header")
                return
        elif scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        await self.app(scope, receive, send)


class TokenGuard:
    """Every request must carry the launch token (checked in constant time); bodies are capped at MAX_BODY."""

    def __init__(self, app: ASGIApp, token: str):
        self.app = app
        self.token = token.encode("utf-8")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        given = headers.get(TOKEN_HEADER, "").encode("utf-8", errors="replace")
        if not hmac.compare_digest(given, self.token):
            await _reject(send, 401, "Missing or wrong token")
            return
        length = headers.get("content-length")
        if length is not None and (not length.isdigit() or int(length) > MAX_BODY):
            await _reject(send, 413, "Request body too large")
            return
        await self.app(scope, capped_receive(receive), send)


class ScopedCORS:
    """CORS for the app's own origins, with DELETE allowed only where the API uses it (/keys/{name})."""

    METHODS = ["GET", "POST", "PUT", "OPTIONS"]
    DELETE_PREFIX = "/keys/"

    @classmethod
    def allows_delete(cls, path: str) -> bool:
        name = path[len(cls.DELETE_PREFIX) :] if path.startswith(cls.DELETE_PREFIX) else ""
        return bool(name) and "/" not in name

    def __init__(self, app: ASGIApp, origins: list[str]):
        common: dict[str, Any] = {
            "allow_origins": origins,
            "allow_headers": [TOKEN_HEADER, "Content-Type"],
            "allow_credentials": False,
            "max_age": 600,
        }
        self.plain = CORSMiddleware(app, allow_methods=self.METHODS, **common)
        self.with_delete = CORSMiddleware(app, allow_methods=[*self.METHODS, "DELETE"], **common)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "") if scope["type"] == "http" else ""
        inner = self.with_delete if self.allows_delete(path) else self.plain
        await inner(scope, receive, send)


def capped_receive(receive: Receive, limit: int = MAX_BODY) -> Receive:
    """receive() that enforces the body limit on bodies sent without a Content-Length (chunked)."""
    seen = 0

    async def wrapped() -> Message:
        nonlocal seen
        message = await receive()
        if message["type"] == "http.request":
            seen += len(message.get("body", b""))
            if seen > limit:
                # raised inside the endpoint's body read, so the 413 comes back as {"detail": ...}
                raise HTTPException(413, "Request body too large")
        return message

    return wrapped


# ---------------------------------------------------------------- request bodies
class InvestigateBody(BaseModel):
    value: str = Field(max_length=4096)
    kind: str = Field(default="auto", max_length=16)
    depth: int = Field(default=1, ge=1, le=3)
    sources: list[str] | None = Field(default=None, max_length=200)


class ExpandEntity(BaseModel):
    id: str = Field(default="", max_length=2200)
    type: str
    value: str = Field(max_length=2048)
    label: str = Field(default="", max_length=2048)
    # how far the board already is from its seed; only used to number the new hops
    depth: int = Field(default=0, ge=0, le=10_000)


class ExpandBody(BaseModel):
    entity: ExpandEntity
    depth: int = Field(default=1, ge=1, le=3)
    sources: list[str] | None = Field(default=None, max_length=200)


class KeyBody(BaseModel):
    value: str = Field(max_length=credentials.MAX_KEY * 2)


# ---------------------------------------------------------------- run setup
def seed_entity(value: str, kind: str) -> Entity:
    if kind not in INPUT_KINDS:
        raise InputError(f"Unknown kind: {kind}")
    text = js_trim(value)
    entity_type = detect_kind(text) if kind == "auto" else kind
    reason = validate(entity_type, text)
    if reason:
        raise InputError(reason)
    return Entity(
        type=entity_type,
        value=canonical_value(entity_type, text),
        seed=True,
        depth=0,
        source="input",
    )


# Types the board may hold in forms the search box does not take: a hash can be a favicon's
# mmh3 ("-1234567890") or a photo's perceptual hash as well as a digest. Expanding one only
# needs a value; sources that take hashes check the kind themselves (engine.types.is_digest).
LOOSE_ON_EXPAND = frozenset({"hash"})


def expand_root(raw: ExpandEntity) -> tuple[Entity, dict[str, str]]:
    """The entity to expand, keeping the id the board knows it by."""
    if raw.type not in ENTITY_TYPES:
        raise InputError(f"Unknown entity type: {raw.type}")
    value = js_trim(raw.value)
    if raw.type in SEARCHABLE and raw.type not in LOOSE_ON_EXPAND:
        reason = validate(raw.type, value)
        if reason:
            raise InputError(reason)
        value = canonical_value(raw.type, value)
    elif not value:
        raise InputError("The entity has no value.")
    elif raw.type == "hash":
        value = value.lower()
    computed = entity_id(raw.type, value)
    board_id = raw.id or computed
    root = Entity(type=raw.type, value=value, label=raw.label or value, id=board_id, depth=raw.depth)
    aliases = {computed: board_id} if computed != board_id else {}
    return root, aliases


def _frame(event: dict[str, Any]) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False, separators=(',', ':'))}\n\n"


@dataclass(frozen=True)
class KeySkip:
    """A source a run leaves out from the start, reported once for the root: a keyed source
    whose key is missing, or a source the person picked that cannot take the ENS name."""

    transform: Transform
    reason: str


def with_key_skips(event: dict[str, Any], root: Entity, skips: list[KeySkip], order: dict[str, int]) -> list[dict[str, Any]]:
    """The start event with the left-out keyed sources in its plan, followed by one "skipped"
    event for each, the way the runner reports a source turned off in settings."""
    depth = root.depth or 0
    items = [{"source_id": s.transform.id, "name": s.transform.name, "entity_id": root.id, "depth": depth} for s in skips]
    plan = sorted([*event.get("plan", []), *items], key=lambda p: order.get(p["source_id"], len(order)))
    out = [{**event, "plan": plan}]
    for s in skips:
        out.append(
            {
                "event": "source",
                "source_id": s.transform.id,
                "name": s.transform.name,
                "entity_id": root.id,
                "depth": depth,
                "state": "skipped",
                "error": s.reason,
            }
        )
    return out


async def sse(run: Run, skips: list[KeySkip] | None = None, order: dict[str, int] | None = None) -> AsyncIterator[str]:
    """RunEvent frames. If the client goes away, Starlette cancels this generator and the run with it."""
    try:
        async for event in run.stream():
            if skips and event.get("event") == "start":
                for ev in with_key_skips(event, run.root, skips, order or {}):
                    yield _frame(ev)
                continue
            yield _frame(event)
    finally:
        run.cancel()


def stream_response(run: Run, skips: list[KeySkip] | None = None, order: dict[str, int] | None = None) -> StreamingResponse:
    return StreamingResponse(
        sse(run, skips, order),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _validation_message(exc: RequestValidationError) -> str:
    errors = exc.errors()
    if not errors:
        return "Invalid request"
    first = errors[0]
    where = ".".join(str(p) for p in first.get("loc", ()) if p != "body")
    message = str(first.get("msg", "invalid value"))
    return f"{where}: {message}" if where else message


# ---------------------------------------------------------------- app
def create_app(
    config: AppConfig,
    *,
    transforms: Iterable[Transform] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    resolver_factory: ResolverFactory | None = None,
) -> FastAPI:
    pool = list(REGISTRY.values() if transforms is None else transforms)
    order = {t.id: i for i, t in enumerate(pool)}
    # sources that touch the target or spend paid credits start switched off until the person turns them on
    store = SettingsStore(
        config.data_dir, known_sources=[t.id for t in pool], active_sources=[t.id for t in pool if t.active or t.paid]
    )
    eng = Engine(store, pool, transport=transport, resolver_factory=resolver_factory)

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        yield
        resolver.shutdown()

    app = FastAPI(
        title="Vantage", version=__version__, docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan
    )
    app.state.engine = eng
    tor.install(app, store, config.data_dir)
    data_updates.install(app, lambda: store.current, config.data_dir, transport=transport)

    # added innermost first: Starlette wraps each new middleware around the previous ones
    app.add_middleware(TokenGuard, token=config.token)
    app.add_middleware(ScopedCORS, origins=config.origins)
    app.add_middleware(HostGuard, port=config.port)

    @app.exception_handler(RequestValidationError)
    async def _invalid(request: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse({"detail": _validation_message(exc)}, status_code=422)

    @app.exception_handler(InputError)
    async def _input(request: Request, exc: InputError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.exception_handler(UnknownSource)
    async def _unknown(request: Request, exc: UnknownSource) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.exception_handler(SettingsError)
    async def _settings(request: Request, exc: SettingsError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.exception_handler(ImageError)
    async def _image(request: Request, exc: ImageError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)

    @app.exception_handler(ReleaseError)
    async def _release(request: Request, exc: ReleaseError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)

    @app.exception_handler(SettingsSaveError)
    async def _settings_not_saved(request: Request, exc: SettingsSaveError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=500)

    @app.exception_handler(credentials.CredentialError)
    async def _credentials(request: Request, exc: credentials.CredentialError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)

    @app.get("/health")
    async def health() -> dict[str, Any]:
        return {"ok": True, "version": __version__, "transforms": len(eng.transforms)}

    @app.get("/sources")
    async def sources() -> dict[str, Any]:
        return {"sources": eng.sources()}

    @app.get("/settings")
    async def get_settings() -> dict[str, Any]:
        return eng.settings.to_dict()

    @app.put("/settings")
    async def put_settings(request: Request) -> dict[str, Any]:
        try:
            patch = await request.json()
        except ValueError:
            raise SettingsError("Settings must be a JSON object.") from None
        return store.update(patch).to_dict()

    # API keys: names and set / not set only. A value goes in with PUT and never comes back out.
    def key_overview() -> dict[str, Any]:
        return credentials.overview((t.id, t.name, t.needs_key) for t in pool)

    def key_state(name: str) -> dict[str, Any]:
        return {"name": name, "set": credentials.is_set(name)}

    def keyed_name(name: str) -> str:
        # only keys a source in this engine uses can be set; the rest would never be read
        if not any(t.needs_key == name for t in pool):
            raise credentials.UnknownKey(f"Unknown API key: {name}")
        return name

    @app.get("/keys")
    async def keys() -> dict[str, Any]:
        return await asyncio.to_thread(key_overview)

    @app.put("/keys/{name}")
    async def put_key(name: str, body: KeyBody) -> dict[str, Any]:
        keyed_name(name)
        await asyncio.to_thread(credentials.set_key, name, body.value)
        return await asyncio.to_thread(key_state, name)

    @app.delete("/keys/{name}")
    async def delete_key(name: str) -> dict[str, Any]:
        keyed_name(name)
        await asyncio.to_thread(credentials.delete_key, name)
        return await asyncio.to_thread(key_state, name)

    @app.get("/image")
    async def image(u: str = "") -> Response:
        pic = await eng.picture(u)
        return Response(
            pic.body,
            media_type=pic.media_type,
            headers={
                "Cache-Control": "private, max-age=86400",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "default-src 'none'",
            },
        )

    @app.get("/release")
    async def latest_release(fresh: bool = False) -> dict[str, Any]:
        return await eng.latest_release(fresh=fresh)

    async def start_run(
        root: Entity, depth: int, only: frozenset[str] | None, aliases: dict[str, str] | None = None
    ) -> StreamingResponse:
        """Start a run without the keyed sources whose key is missing.

        Which keys are set is looked up once, here, so such a source is never scheduled for any
        entity (no store reads, no events per entity); it is reported once, as skipped, for the
        entity the person asked about, the way a source turned off in settings is. A source
        turned off in settings is left to the runner and its key is not looked at.
        """
        picked = only
        disabled = set(eng.settings.disabled_sources)
        candidates = [t for t in pool if t.needs_key and t.id not in disabled and (only is None or t.id in only)]
        missing = await asyncio.to_thread(keys_missing, candidates) if candidates else {}
        if missing:
            only = frozenset((only if only is not None else set(order)) - set(missing))
        run = eng.new_run(root, depth, only, aliases=aliases)
        skips = [KeySkip(t, missing[t.id]) for t in pool if t.id in missing and t.applies_to(root)]
        if picked is not None:
            skips += [KeySkip(t, ENS_SKIP) for t in pool if t.id in picked and t.refuses_ens(root)]
        return stream_response(run, skips, order)

    @app.post("/investigate")
    async def investigate(body: InvestigateBody) -> StreamingResponse:
        seed = seed_entity(body.value, body.kind)
        return await start_run(seed, body.depth, eng.check_sources(body.sources))

    @app.post("/expand")
    async def expand(body: ExpandBody) -> StreamingResponse:
        root, aliases = expand_root(body.entity)
        return await start_run(root, body.depth, eng.check_sources(body.sources), aliases)

    return app
