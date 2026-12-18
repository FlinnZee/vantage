"""The API-key store and keyed sources, against an in-memory keyring. Nothing here touches the real OS store."""
import asyncio
import dataclasses
import json
import logging
import sys
import threading
import time
import types

import pytest
from conftest import ent
from keyring.backend import KeyringBackend
from keyring.errors import KeyringLocked, PasswordDeleteError

from engine import credentials
from engine.registry import (
    KEY_MASK,
    NEEDS_KEY,
    REGISTRY,
    Ctx,
    Result,
    RunKeys,
    SourceError,
    SourceLimited,
    SourceSkipped,
    Transform,
    keys_missing,
    mask_key,
    register,
)
from engine.settings import Settings
from engine.types import Edge, Entity, Finding, GeoPoint, TimePoint, digest_of, is_digest

SECRET = "sk-test-0123456789abcdef"


class MemoryKeyring(KeyringBackend):
    """What the OS store does, kept in a dict. calls records every operation."""

    priority = 1  # type: ignore[assignment]

    def __init__(self):
        super().__init__()
        self.items: dict[tuple[str, str], str] = {}
        self.calls: list[str] = []
        self.fail: Exception | None = None
        self.slow: dict[str, threading.Event] = {}  # service -> reads of it wait for this

    @property
    def reads(self) -> int:
        return self.calls.count("get")

    def get_password(self, service, username):
        self.calls.append("get")
        if service in self.slow:
            self.slow[service].wait(5)
        if self.fail:
            raise self.fail
        return self.items.get((service, username))

    def set_password(self, service, username, password):
        self.calls.append("set")
        if self.fail:
            raise self.fail
        self.items[(service, username)] = password

    def delete_password(self, service, username):
        self.calls.append("delete")
        if self.fail:
            raise self.fail
        if (service, username) not in self.items:
            raise PasswordDeleteError("not found")
        del self.items[(service, username)]


@pytest.fixture
def ring():
    backend = MemoryKeyring()
    credentials.use_backend(backend, "the test store")
    yield backend
    credentials.reset_backend()


@pytest.fixture
def no_store():
    credentials.use_backend(None)
    yield
    credentials.reset_backend()


def new_ctx() -> Ctx:
    """A fresh context, as each run gets one (keys are read once per context)."""
    return Ctx(net=None, dns=None, settings=Settings())  # type: ignore[arg-type]


# ---------------------------------------------------------------- store
def test_keys_are_saved_under_their_own_service_and_read_back(ring):
    assert credentials.is_set("shodan") is False and credentials.read_key("shodan") is None
    credentials.set_key("shodan", f"  {SECRET}\n")
    assert ring.items == {("Vantage/shodan", "api-key"): SECRET}
    assert credentials.is_set("shodan") is True and credentials.read_key("shodan") == SECRET
    credentials.set_key("shodan", "replaced-key")
    assert credentials.read_key("shodan") == "replaced-key"
    credentials.delete_key("shodan")
    assert credentials.is_set("shodan") is False and ring.items == {}
    credentials.delete_key("shodan")  # removing a key that is not there is fine


@pytest.mark.parametrize(
    "value, message",
    [
        ("", "Paste the key first."),
        ("   ", "Paste the key first."),
        ("two words", "API keys only use letters, digits and punctuation, without spaces."),
        ("abc\r\nX-Evil: 1", "API keys only use letters, digits and punctuation, without spaces."),
        ("clé-0123456789", "API keys only use letters, digits and punctuation, without spaces."),
        ("k" * 1025, "That is longer than any API key (1024 characters at most)."),
        ("a", "That is shorter than any API key (8 characters at least). Paste the whole key."),
        ("  1234567 ", "That is shorter than any API key (8 characters at least). Paste the whole key."),
        (12345, "The key must be text."),
    ],
)
def test_bad_values_are_refused_and_nothing_is_stored(ring, value, message):
    with pytest.raises(credentials.BadKeyValue) as err:
        credentials.set_key("shodan", value)
    assert str(err.value) == message and err.value.status == 422
    assert ring.items == {}


def test_unknown_names_are_refused(ring):
    for call in (credentials.is_set, credentials.read_key, credentials.delete_key):
        with pytest.raises(credentials.UnknownKey):
            call("nope")
    with pytest.raises(credentials.UnknownKey) as err:
        credentials.set_key("nope", SECRET)
    assert err.value.status == 404 and ring.calls == []


def test_without_a_secure_store_nothing_is_stored(no_store):
    info = credentials.store_info()
    assert info["available"] is False and info["name"] is None
    assert "no secure key store" in info["message"] and "Windows Credential Manager" in info["message"]
    with pytest.raises(credentials.NoSecureStore) as err:
        credentials.set_key("shodan", SECRET)
    assert err.value.status == 503 and "will not save API keys" in str(err.value)
    with pytest.raises(credentials.NoSecureStore):
        credentials.delete_key("shodan")
    assert credentials.is_set("shodan") is False and credentials.read_key("shodan") is None


def test_store_failures_are_readable_and_never_echo_the_error_text(ring, caplog):
    credentials.set_key("hunter", SECRET)
    ring.fail = KeyringLocked(f"collection locked {SECRET}")
    with pytest.raises(credentials.CredentialError) as err:
        credentials.read_key("hunter")
    assert str(err.value) == "The test store is locked. Unlock it and try again."
    assert isinstance(err.value, credentials.StoreLocked) and err.value.status == 423
    assert credentials.is_set("hunter") is None  # could not be asked
    ring.fail = RuntimeError(f"D-Bus went away {SECRET}")
    with pytest.raises(credentials.CredentialError) as err:
        credentials.set_key("hunter", "other-key")
    assert str(err.value) == "Vantage could not save the key in the test store. Try again."
    with pytest.raises(credentials.CredentialError):
        credentials.delete_key("hunter")
    assert SECRET not in caplog.text and "other-key" not in caplog.text


# ---------------------------------------------------------------- detection
class _Viable(KeyringBackend):
    priority = 1  # type: ignore[assignment]
    persist = "enterprise"

    def get_password(self, service, username):
        return None

    def set_password(self, service, username, password):
        pass

    def delete_password(self, service, username):
        pass


class _NotViable(_Viable):
    @property
    def priority(self):  # type: ignore[override]
        raise RuntimeError("no daemon")


def test_only_listed_secure_backends_are_ever_picked(monkeypatch):
    fake = types.ModuleType("vantage_fake_backends")
    fake.NotViable = type("NotViable", (_NotViable,), {})
    fake.NotViable.viable = False
    fake.WinVaultKeyring = type("WinVaultKeyring", (_Viable,), {})
    fake.Broken = None  # getattr works, calling it does not
    monkeypatch.setitem(sys.modules, "vantage_fake_backends", fake)
    monkeypatch.setattr(credentials, "_platform", lambda: "testos")
    monkeypatch.setattr(
        credentials,
        "_SECURE",
        {
            "testos": [
                ("vantage_missing_module", "Keyring", "missing"),
                ("vantage_fake_backends", "NotViable", "not running"),
                ("vantage_fake_backends", "Broken", "broken"),
                ("vantage_fake_backends", "WinVaultKeyring", "the chosen store"),
            ]
        },
    )
    store = credentials._detect()
    assert store is not None and store.label == "the chosen store"
    # Windows keys stay on this machine instead of roaming with a domain profile
    assert store.backend.persist == "local machine"
    monkeypatch.setattr(credentials, "_SECURE", {"testos": [("vantage_fake_backends", "NotViable", "x")]})
    assert credentials._detect() is None
    # a platform with nothing listed (or keyring's own choice, plain files included) gets no store
    monkeypatch.setattr(credentials, "_SECURE", {})
    assert credentials._detect() is None


def test_detected_store_is_reused_and_a_missing_one_is_looked_for_again(monkeypatch):
    credentials.reset_backend()
    found: list[object] = [None]
    calls = []

    def detect():
        calls.append(1)
        return found[0]

    monkeypatch.setattr(credentials, "_detect", detect)
    try:
        assert credentials.store_info()["available"] is False
        assert credentials.store_info()["available"] is False
        found[0] = credentials._Store(MemoryKeyring(), "late store")
        assert credentials.store_info() == {"available": True, "name": "late store", "message": None}
        assert credentials.store_info()["name"] == "late store"
        assert len(calls) == 3
    finally:
        credentials.reset_backend()


# ---------------------------------------------------------------- catalogue
def test_catalogue_has_the_planned_services_in_plain_words():
    assert list(credentials.KEYS)[:9] == [
        "hibp", "shodan", "censys", "abuseipdb", "securitytrails", "virustotal", "hunter", "numverify", "whoisxml",
    ]
    for spec in credentials.KEYS.values():
        assert spec.service and spec.adds.endswith(".") and spec.where.endswith(".")
        for text in (spec.adds, spec.where):
            assert "http" not in text and "·" not in text and "→" not in text


def test_define_key_checks_names():
    for bad in ("", "Shodan", "has space", "dash-ed", "ünï"):
        with pytest.raises(ValueError):
            credentials.define_key(bad, "x", "x.", "x.")
    try:
        spec = credentials.define_key("example_service", "Example", "Adds a thing.", "Get one on example.com.")
        assert credentials.KEYS["example_service"] is spec
    finally:
        credentials.KEYS.pop("example_service", None)


def test_overview_reports_set_state_and_never_values(ring):
    credentials.set_key("shodan", SECRET)
    sources = [("a", "Shodan host", "shodan"), ("b", "Shodan DNS", "shodan"), ("c", "Hunter", "hunter"), ("d", "Free", None)]
    out = credentials.overview(sources)
    assert out["store"] == {"available": True, "name": "the test store", "message": None}
    assert [k["name"] for k in out["keys"]] == ["shodan", "hunter"]  # catalogue order, used keys only
    shodan = out["keys"][0]
    assert shodan["set"] is True and shodan["service"] == "Shodan"
    assert shodan["sources"] == [{"id": "a", "name": "Shodan host"}, {"id": "b", "name": "Shodan DNS"}]
    assert out["keys"][1]["set"] is False
    assert SECRET not in json.dumps(out)


# ---------------------------------------------------------------- keyed sources
def keyed_transform(fn, key: str = "shodan") -> Transform:
    return Transform("t_keyed", "Keyed", frozenset({"ip"}), "keyed test source", True, fn, needs_key=key)


async def test_keyed_source_without_a_key_is_skipped_and_never_runs(ring):
    ran = []

    async def fn(entity, ctx):
        ran.append(ctx.key)
        return Result()

    t = keyed_transform(fn)
    with pytest.raises(SourceSkipped) as err:
        await t.run(ent("ip", "203.0.113.7"), new_ctx())
    assert str(err.value) == NEEDS_KEY == "Needs an API key. Add it in Settings > API keys."
    assert ran == []


async def test_keyed_source_without_a_store_is_skipped(no_store):
    async def fn(entity, ctx):
        raise AssertionError("must not run")

    with pytest.raises(SourceSkipped) as err:
        await keyed_transform(fn).run(ent("ip", "203.0.113.7"), new_ctx())
    assert str(err.value) == NEEDS_KEY


async def test_keyed_source_gets_its_key_on_a_copy_of_the_context(ring):
    credentials.set_key("shodan", SECRET)
    seen = []

    async def fn(entity, ctx):
        seen.append(ctx.key)
        return None

    t = keyed_transform(fn)
    ctx = new_ctx()
    result = await t.run(ent("ip", "203.0.113.7"), ctx)
    assert seen == [SECRET] and ctx.key is None
    assert isinstance(result, Result) and result.entities == []
    copy = dataclasses.replace(ctx, key=SECRET)
    assert SECRET not in repr(copy) and copy.keys is ctx.keys


async def test_a_locked_store_skips_with_its_reason(ring):
    credentials.set_key("shodan", SECRET)
    ring.fail = KeyringLocked("locked")

    async def fn(entity, ctx):
        raise AssertionError("must not run")

    with pytest.raises(SourceSkipped) as err:
        await keyed_transform(fn).run(ent("ip", "203.0.113.7"), new_ctx())
    assert "locked" in str(err.value)


async def test_the_key_is_masked_in_errors(ring):
    credentials.set_key("shodan", SECRET)

    async def limited(entity, ctx):
        raise SourceLimited(f"429 for https://api.example.com/?key={ctx.key}")

    with pytest.raises(SourceLimited) as err:
        await keyed_transform(limited).run(ent("ip", "203.0.113.7"), new_ctx())
    assert SECRET not in str(err.value) and KEY_MASK in str(err.value)

    async def crash(entity, ctx):
        try:
            raise ValueError(f"bad url ?key={ctx.key}")
        except ValueError:
            raise KeyError("parse") from None

    async def chained(entity, ctx):
        try:
            raise ValueError(f"bad url ?key={ctx.key}")
        except ValueError as exc:
            raise RuntimeError("wrapped") from exc

    with pytest.raises(KeyError):  # nothing to mask: the original error goes through untouched
        await keyed_transform(crash).run(ent("ip", "203.0.113.7"), new_ctx())
    with pytest.raises(SourceError) as err:
        await keyed_transform(chained).run(ent("ip", "203.0.113.7"), new_ctx())
    assert err.value.__cause__ is None and err.value.__suppress_context__
    assert SECRET not in str(err.value)


async def test_the_key_is_masked_in_results(ring):
    credentials.set_key("shodan", SECRET)

    async def leaky(entity, ctx):
        out = Result(note=f"used {ctx.key}")
        child = Entity(
            type="url",
            value="https://example.com/report",
            label=f"report {ctx.key}",
            url=f"https://example.com/report?key={ctx.key}",
            props={"query": f"key={ctx.key}", "ok": "fine"},
            findings=[Finding("Leak", f"k={ctx.key}", "info", "Keyed")],
        )
        out.link(entity, child, f"via {ctx.key}")
        out.link(entity, Entity(type="url", value=f"https://example.com/?key={ctx.key}"), "bad")
        return out

    result = await keyed_transform(leaky).run(ent("ip", "203.0.113.7"), new_ctx())
    text = json.dumps([e.to_dict() for e in result.entities] + [ed.to_dict() for ed in result.edges]) + str(result.note)
    assert SECRET not in text and KEY_MASK in text
    assert [e.value for e in result.entities] == ["https://example.com/report"]  # the one carrying the key is dropped
    assert len(result.edges) == 1 and result.entities[0].props["ok"] == "fine"


def test_registration_checks_keys_and_types():
    async def fn(entity, ctx):
        return Result()

    with pytest.raises(ValueError, match="not in credentials.KEYS"):
        register("t_bad_key", "Bad", ["ip"], "x", needs_key="nope")(fn)
    with pytest.raises(ValueError, match="unknown entity type"):
        register("t_bad_type", "Bad", ["planet"], "x")(fn)
    assert "t_bad_key" not in REGISTRY and "t_bad_type" not in REGISTRY
    try:
        out = register("t_keyed_ok", "Keyed", ["asn", "hash"], "x", needs_key="virustotal", active=True)(fn)
        assert out is fn  # the module keeps the plain function, for tests
        t = REGISTRY["t_keyed_ok"]
        assert t.needs_key == "virustotal" and t.active and t.run is not fn
        info = t.info(enabled=False)
        assert info["needs_key"] == "virustotal" and info["active"] is True and info["accepts"] == ["asn", "hash"]
        again = dataclasses.replace(t, name="Renamed")
        assert again.run is t.run  # not wrapped twice
    finally:
        REGISTRY.pop("t_keyed_ok", None)


def test_keyless_transforms_are_left_alone():
    async def fn(entity, ctx):
        return Result()

    t = Transform("t_free", "Free", frozenset({"ip"}), "x", True, fn)
    assert t.run is fn and t.needs_key is None and t.active is False
    assert t.info(enabled=True)["needs_key"] is None


# ---------------------------------------------------------------- 2.1 review fixes
async def test_a_key_is_read_once_per_run_however_many_entities_use_it(ring):
    credentials.set_key("shodan", SECRET)
    ring.calls.clear()
    seen = []

    async def fn(entity, ctx):
        seen.append(ctx.key)
        await asyncio.sleep(0)
        return Result()

    t = keyed_transform(fn)
    ctx = new_ctx()
    await asyncio.gather(*(t.run(ent("ip", f"203.0.113.{i}"), ctx) for i in range(1, 22)))
    assert seen == [SECRET] * 21 and ring.reads == 1
    # the next run reads it again, so a key replaced in between is picked up
    credentials.set_key("shodan", "replaced-key-0001")
    await t.run(ent("ip", "203.0.113.1"), new_ctx())
    assert seen[-1] == "replaced-key-0001" and ring.reads == 2


async def test_a_missing_key_or_a_failing_store_is_asked_once_per_run(ring):
    async def fn(entity, ctx):
        raise AssertionError("must not run")

    ctx = new_ctx()
    for i in range(5):
        with pytest.raises(SourceSkipped, match="Needs an API key"):
            await keyed_transform(fn).run(ent("ip", f"203.0.113.{i + 1}"), ctx)
    assert ring.reads == 1

    ring.calls.clear()
    ring.fail = KeyringLocked("locked")
    ctx = new_ctx()
    for key in ("shodan", "hunter", "shodan", "censys"):
        with pytest.raises(SourceSkipped) as err:
            await keyed_transform(fn, key).run(ent("ip", "203.0.113.9"), ctx)
        assert str(err.value) == "The test store is locked. Unlock it and try again."
    # one prompt to unlock at most: after the first failure no other key is asked for this run
    assert ring.reads == 1


def test_a_copy_with_another_key_wraps_the_source_once(ring):
    credentials.set_key("hunter", SECRET)
    seen = []

    async def fn(entity, ctx):
        seen.append(ctx.key)
        return Result()

    t = keyed_transform(fn)
    other = dataclasses.replace(t, needs_key="hunter")
    assert other.run._vantage_inner is fn and other.run._vantage_key == "hunter"
    ring.calls.clear()
    asyncio.run(other.run(ent("ip", "203.0.113.7"), new_ctx()))
    assert seen == [SECRET] and ring.reads == 1  # one read: not wrapped twice
    free = dataclasses.replace(t, needs_key=None)
    assert free.run is fn


def test_masking_reaches_every_text_field_and_leaves_short_text_alone():
    key = "sk-live-9f8e7d6c5b4a"
    parent = Entity(type="ip", value="203.0.113.7")
    child = Entity(
        type="url",
        value="https://example.com/a",
        label=f"a {key}",
        source=f"Keyed {key}",
        sources=[f"Keyed {key}", "Other"],
        props={f"q_{key}": f"v {key}", "plain": "fine"},
        findings=[Finding(f"L {key}", f"V {key}", "info", f"S {key}")],
        method=f"m {key}",
        geo=GeoPoint(1.0, 2.0, label=f"near {key}"),
        times=[TimePoint(f"Seen {key}", "2025-01-02")],
        avatar=f"https://example.com/a.png?k={key}",
        url=f"https://example.com/a?k={key}",
    )
    leaky = Entity(type="url", value=f"https://example.com/?k={key}")
    out = Result(note=f"note {key}")
    out.link(parent, child, f"via {key}")
    out.link(parent, leaky)
    out.edges.append(Edge(f"url:{key}", parent.id, "from a node that is not here"))
    masked = mask_key(out, key)
    text = json.dumps([e.to_dict() for e in masked.entities] + [ed.to_dict() for ed in masked.edges]) + str(masked.note)
    assert key not in text and text.count(KEY_MASK) >= 12
    assert [e.value for e in masked.entities] == ["https://example.com/a"]
    assert [ed.target for ed in masked.edges] == [child.id]
    assert masked.entities[0].props["plain"] == "fine" and masked.entities[0].geo.lat == 1.0
    # a key always has MIN_KEY characters, so ordinary text never matches it by chance
    assert credentials.MIN_KEY >= 8


def test_key_states_use_what_is_known_and_ask_the_store_once(ring):
    credentials.set_key("shodan", SECRET)
    ring.calls.clear()
    assert credentials.key_states(["shodan", "hunter", "shodan"]) == {"shodan": True, "hunter": False}
    assert ring.reads == 1  # shodan was known from saving it; hunter had to be asked
    assert credentials.key_states(["shodan", "hunter"]) == {"shodan": True, "hunter": False} and ring.reads == 1
    credentials.delete_key("shodan")
    assert credentials.key_states(["shodan"]) == {"shodan": False} and ring.reads == 1
    # a key removed outside Vantage is noticed at the next read
    credentials.set_key("hunter", SECRET)
    ring.items.clear()
    assert credentials.read_key("hunter") is None
    assert credentials.key_states(["hunter"]) == {"hunter": False}


def test_key_states_stop_at_the_first_store_failure(ring):
    ring.fail = KeyringLocked("locked")
    states = credentials.key_states(["shodan", "hunter", "censys"])
    assert set(states.values()) == {"The test store is locked. Unlock it and try again."}
    assert ring.reads == 1


def test_key_states_without_a_store_are_all_unset(no_store):
    assert credentials.key_states(["shodan", "hunter"]) == {"shodan": False, "hunter": False}


def test_keys_missing_names_the_sources_that_cannot_run(ring):
    credentials.set_key("shodan", SECRET)

    async def fn(entity, ctx):
        return Result()

    have = keyed_transform(fn, "shodan")
    lack = dataclasses.replace(keyed_transform(fn, "hunter"), id="t_lack")
    free = Transform("t_free", "Free", frozenset({"ip"}), "x", True, fn)
    assert keys_missing([have, lack, free]) == {"t_lack": NEEDS_KEY}
    ring.fail = KeyringLocked("locked")
    credentials.reset_backend()
    credentials.use_backend(ring, "the test store")  # forget what is known, so the store is asked
    assert keys_missing([have, lack]) == {
        "t_keyed": "The test store is locked. Unlock it and try again.",
        "t_lack": "The test store is locked. Unlock it and try again.",
    }


def test_overview_stops_asking_after_a_failure_and_says_why(ring):
    ring.fail = KeyringLocked("locked")
    out = credentials.overview([("a", "A", "shodan"), ("b", "B", "hunter"), ("c", "C", "censys")])
    assert [k["set"] for k in out["keys"]] == [None, None, None]
    assert out["store"] == {"available": True, "name": "the test store", "message": "The test store is locked. Unlock it and try again."}
    assert ring.reads == 1


def test_a_slow_store_read_does_not_hold_up_other_calls(ring):
    credentials.set_key("shodan", SECRET)
    gate = threading.Event()
    ring.slow["Vantage/shodan"] = gate
    reader = threading.Thread(target=credentials.read_key, args=("shodan",))
    reader.start()
    try:
        time.sleep(0.05)  # the read is now waiting inside the store
        started = time.monotonic()
        assert credentials.is_set("hunter") is False
        credentials.set_key("hunter", SECRET)
        assert credentials.overview([("b", "B", "hunter")])["keys"][0]["set"] is True
        assert time.monotonic() - started < 1.0
    finally:
        gate.set()
        reader.join(5)


def test_a_read_that_overlaps_a_save_does_not_leave_a_stale_state(ring):
    gate = threading.Event()
    ring.slow["Vantage/shodan"] = gate
    reader = threading.Thread(target=credentials.is_set, args=("shodan",))
    reader.start()
    time.sleep(0.05)
    ring.slow.clear()
    credentials.set_key("shodan", SECRET)  # lands while the read above is still out
    ring.items.clear()  # make the overlapping read come back with nothing
    gate.set()
    reader.join(5)
    assert credentials._known.get("shodan") is True  # the save is what counts, not the stale read


def test_dev_logging_keeps_request_urls_out_of_the_console():
    import server

    root = logging.getLogger()
    saved = {name: logging.getLogger(name).level for name in ("", *server.QUIET_LOGGERS)}
    try:
        server.setup_logging(dev=True)
        for name in server.QUIET_LOGGERS:
            assert logging.getLogger(name).getEffectiveLevel() >= logging.WARNING
            assert not logging.getLogger(name).isEnabledFor(logging.INFO)
    finally:
        for name, level in saved.items():
            logging.getLogger(name or None).setLevel(level)
        assert root.level == saved[""]


@pytest.mark.parametrize(
    "value, props, digest",
    [
        ("d41d8cd98f00b204e9800998ecf8427e", {}, "md5"),
        ("da39a3ee5e6b4b0d3255bfef95601890afd80709", {"algorithm": "SHA-1"}, "sha1"),
        ("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", {"algorithm": "sha256"}, "sha256"),
        # a perceptual hash is never a file digest, whatever its length
        ("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", {"algorithm": "phash"}, None),
        ("8f373714acfcf4d0", {"algorithm": "phash"}, None),
        ("-1234567890", {"algorithm": "mmh3", "of": "favicon"}, None),
    ],
)
def test_digest_of_tells_file_digests_from_other_hashes(value, props, digest):
    e = Entity(type="hash", value=value, props=props)
    assert digest_of(e) == digest and is_digest(e) is (digest is not None)
    assert digest_of(Entity(type="domain", value="example.com")) is None


def test_discovery_reports_folders_it_cannot_load(tmp_path, monkeypatch, caplog):
    from engine import transforms

    pkg = tmp_path / "vantage_disc_pkg"
    (pkg / "keyed").mkdir(parents=True)
    (pkg / "loose").mkdir()
    (pkg / "keyed" / "deeper").mkdir()
    (pkg / "__init__.py").write_text("")
    (pkg / "zeta.py").write_text("")
    (pkg / "alpha.py").write_text("")
    (pkg / "_helper.py").write_text("raise RuntimeError('helpers are not imported')")
    (pkg / "keyed" / "__init__.py").write_text("")
    (pkg / "keyed" / "one.py").write_text("")
    (pkg / "keyed" / "deeper" / "__init__.py").write_text("")
    (pkg / "keyed" / "deeper" / "two.py").write_text("")
    (pkg / "loose" / "three.py").write_text("")
    monkeypatch.syspath_prepend(str(tmp_path))
    with caplog.at_level(logging.WARNING, logger="vantage.transforms"):
        loaded = transforms.discover("vantage_disc_pkg", [str(pkg)], first=("zeta",))
    assert loaded == ("vantage_disc_pkg.zeta", "vantage_disc_pkg.alpha", "vantage_disc_pkg.keyed.one")
    assert transforms.unloaded([str(pkg)]) == ["keyed/deeper", "loose"]
    assert "loose is not loaded" in caplog.text and "keyed/deeper is not loaded" in caplog.text
    # and the real package has none
    assert transforms.UNLOADED == ()
