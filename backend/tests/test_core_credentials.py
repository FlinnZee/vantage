"""The key store's Windows replace path, masking of URL-encoded keys and where the key wording lives."""
from __future__ import annotations

import ast
from pathlib import Path

import httpx
import pytest
from keyring.backends import Windows
from test_credentials import MemoryKeyring

from engine import credentials
from engine.registry import KEY_MASK, Ctx, Result, SourceError, Transform, key_forms, mask_key
from engine.settings import Settings
from engine.types import Entity, Finding

BACKEND = Path(__file__).resolve().parent.parent
OLD = "old-key-0123456789"
NEW = "new-key-9876543210"


class _WinError(Exception):
    def __init__(self, winerror: int, funcname: str, message: str = ""):
        super().__init__(winerror, funcname, message)
        self.winerror = winerror
        self.funcname = funcname


class FakeWin32Cred:
    """Windows Credential Manager as win32cred shows it: generic credentials by target name."""

    CRED_TYPE_GENERIC = 1
    CRED_PERSIST_SESSION = 1
    CRED_PERSIST_LOCAL_MACHINE = 2
    CRED_PERSIST_ENTERPRISE = 3

    def __init__(self) -> None:
        self.vault: dict[str, dict] = {}

    @property
    def values(self) -> dict[str, str]:
        return {t: c["CredentialBlob"].decode("utf-16") for t, c in self.vault.items()}

    def CredRead(self, Type: int, TargetName: str) -> dict:  # noqa: N802, N803
        if TargetName not in self.vault:
            raise _WinError(1168, "CredRead", "Element not found.")
        return dict(self.vault[TargetName])

    def CredWrite(self, credential: dict, flags: int) -> None:  # noqa: N802
        self.vault[credential["TargetName"]] = {**credential, "CredentialBlob": credential["CredentialBlob"].encode("utf-16")}

    def CredDelete(self, Type: int, TargetName: str) -> None:  # noqa: N802, N803
        if TargetName not in self.vault:
            raise _WinError(1168, "CredDelete", "Element not found.")
        del self.vault[TargetName]


class FakePywintypes:
    error = _WinError


@pytest.fixture
def windows(monkeypatch):
    """keyring's real WinVaultKeyring over an in-memory Credential Manager."""
    cred = FakeWin32Cred()
    monkeypatch.setattr(Windows, "win32cred", cred, raising=False)
    monkeypatch.setattr(Windows, "pywintypes", FakePywintypes, raising=False)
    backend = Windows.WinVaultKeyring()
    backend.persist = "local machine"
    credentials.use_backend(backend, "Windows Credential Manager")
    yield cred
    credentials.reset_backend()


def test_keyring_itself_keeps_a_replaced_value_on_windows(windows):
    # why set_key removes the old credential first
    backend = Windows.WinVaultKeyring()
    backend.set_password("Vantage/shodan", "api-key", OLD)
    backend.set_password("Vantage/shodan", "api-key", NEW)
    assert windows.values == {"Vantage/shodan": NEW, "api-key@Vantage/shodan": OLD}


def test_replacing_a_key_on_windows_leaves_nothing_of_the_old_one(windows):
    credentials.set_key("shodan", OLD)
    credentials.set_key("shodan", NEW)
    assert windows.values == {"Vantage/shodan": NEW}
    assert windows.vault["Vantage/shodan"]["Persist"] == FakeWin32Cred.CRED_PERSIST_LOCAL_MACHINE
    assert credentials.read_key("shodan") == NEW
    credentials.delete_key("shodan")
    assert windows.values == {}
    credentials.delete_key("shodan")


def test_a_leftover_from_an_earlier_version_goes_on_the_next_save(windows):
    windows.CredWrite({"TargetName": "Vantage/hibp", "UserName": "api-key", "CredentialBlob": OLD}, 0)
    windows.CredWrite({"TargetName": "api-key@Vantage/hibp", "UserName": "api-key", "CredentialBlob": "older-key-000000"}, 0)
    credentials.set_key("hibp", NEW)
    assert windows.values == {"Vantage/hibp": NEW}


def test_other_stores_replace_in_place():
    ring = MemoryKeyring()
    credentials.use_backend(ring)
    try:
        credentials.set_key("shodan", OLD)
        credentials.set_key("shodan", NEW)
    finally:
        credentials.reset_backend()
    assert ring.calls == ["set", "set"] and ring.items == {("Vantage/shodan", "api-key"): NEW}


def test_a_failed_removal_before_a_save_is_reported(windows, monkeypatch):
    credentials.set_key("shodan", OLD)

    def broken(**kw):
        raise _WinError(5, "CredDelete", "Access is denied.")

    monkeypatch.setattr(windows, "CredDelete", lambda Type, TargetName: broken())
    with pytest.raises(credentials.CredentialError) as err:
        credentials.set_key("shodan", NEW)
    assert str(err.value) == "Vantage could not save the key in Windows Credential Manager. Try again."
    assert NEW not in str(err.value)


def test_a_failed_save_after_the_removal_puts_the_old_key_back(windows, monkeypatch):
    credentials.set_key("shodan", OLD)
    write = windows.CredWrite

    def refuse_the_new_key(credential: dict, flags: int) -> None:
        if credential["CredentialBlob"] == NEW:
            raise _WinError(1312, "CredWrite", "A specified logon session does not exist.")
        write(credential, flags)

    monkeypatch.setattr(windows, "CredWrite", refuse_the_new_key)
    with pytest.raises(credentials.CredentialError) as err:
        credentials.set_key("shodan", NEW)
    assert str(err.value) == "Vantage could not save the key in Windows Credential Manager. Try again."
    assert windows.values == {"Vantage/shodan": OLD}
    assert credentials.read_key("shodan") == OLD


def test_a_failed_save_says_so_when_the_old_key_is_gone_too(windows, monkeypatch):
    credentials.set_key("shodan", OLD)

    def full(credential: dict, flags: int) -> None:
        raise _WinError(1312, "CredWrite", "A specified logon session does not exist.")

    monkeypatch.setattr(windows, "CredWrite", full)
    with pytest.raises(credentials.CredentialError) as err:
        credentials.set_key("shodan", NEW)
    assert str(err.value) == (
        "Vantage could not save the key in Windows Credential Manager, and the key saved before was removed. "
        "Save the key again."
    )
    assert OLD not in str(err.value) and NEW not in str(err.value)
    assert windows.values == {}


# ---------------------------------------------------------------- URL-encoded keys
ODD_KEY = "abc+def/ghi=jk&lm"


def test_key_forms_cover_what_a_query_string_holds():
    sent = str(httpx.URL("https://api.example/v1", params={"apiKey": ODD_KEY})).split("apiKey=", 1)[1]
    forms = key_forms(ODD_KEY)
    assert sent in forms and ODD_KEY in forms
    assert "abc%2bdef%2fghi%3djk%26lm" in forms
    assert key_forms("plainalnumkey123") == ("plainalnumkey123",)


async def test_an_encoded_key_is_masked_in_errors_and_results():
    ring = MemoryKeyring()
    credentials.use_backend(ring)
    credentials.set_key("whoisxml", ODD_KEY)
    encoded = str(httpx.URL("https://api.example/", params={"apiKey": ODD_KEY})).split("apiKey=", 1)[1]

    async def echoes_error(entity: Entity, ctx: Ctx) -> Result:
        raise SourceError(f"The service said: bad request for https://api.example/?apiKey={encoded}&q=1")

    async def echoes_result(entity: Entity, ctx: Ctx) -> Result:
        out = Result(note=f"asked with apiKey={encoded.lower()}")
        out.link(entity, Entity(type="url", value=f"https://api.example/?apiKey={encoded}"), "leaks")
        out.annotate(entity, findings=[Finding("Request", f"key={encoded}", "info", "test")], props={"sent": encoded})
        return out

    ctx = Ctx(net=None, dns=None, settings=Settings())  # type: ignore[arg-type]
    try:
        t = Transform("odd", "Odd", frozenset({"domain"}), "echoes", True, echoes_error, needs_key="whoisxml")
        with pytest.raises(SourceError) as err:
            await t.run(Entity(type="domain", value="example.com"), ctx)
        assert encoded not in str(err.value) and f"apiKey={KEY_MASK}&q=1" in str(err.value)

        t = Transform("odd2", "Odd", frozenset({"domain"}), "echoes", True, echoes_result, needs_key="whoisxml")
        result = await t.run(Entity(type="domain", value="example.com"), ctx)
    finally:
        credentials.reset_backend()
    text = repr(result)
    assert encoded not in text and encoded.lower() not in text and ODD_KEY not in text
    assert [e.type for e in result.entities] == ["domain"]  # the url holding the key is dropped
    assert result.entities[0].props == {"sent": KEY_MASK}
    assert result.note == f"asked with apiKey={KEY_MASK}"
    assert result.edges == []


def test_masking_leaves_ordinary_text_alone():
    result = Result(note="nothing secret here: abc%2Bdef")
    assert mask_key(result, ODD_KEY).note == "nothing secret here: abc%2Bdef"


# ---------------------------------------------------------------- key wording
BUILT_IN = ("hibp", "shodan", "censys", "abuseipdb", "securitytrails", "virustotal", "hunter", "numverify", "whoisxml")


def test_the_key_wording_for_built_in_services_lives_in_credentials_py():
    """No source module rewrites the wording of a key credentials.py defines, so the API keys
    page reads the same whichever modules are loaded."""
    overrides = []
    for path in (BACKEND / "engine" / "transforms").rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Call) and getattr(node.func, "attr", getattr(node.func, "id", None)) == "define_key":
                first = node.args[0] if node.args else None
                if isinstance(first, ast.Constant) and first.value in BUILT_IN:
                    overrides.append(f"{path.name}: {first.value}")
    assert overrides == []
    assert list(credentials.KEYS)[: len(BUILT_IN)] == list(BUILT_IN)
    assert "software, certificate" in credentials.KEYS["shodan"].adds and "history" not in credentials.KEYS["shodan"].adds
    assert "paste" in credentials.KEYS["hibp"].adds
    assert "ID:SECRET" in credentials.KEYS["censys"].where
    assert "HTTPS" in credentials.KEYS["numverify"].where
