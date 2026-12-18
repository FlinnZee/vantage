"""ENS names against canned enstate.rs and ENSData answers. Offline; the name and addresses are made up."""
import httpx
import pytest
from conftest import by_type, ent, json_response, make_ctx, routes
from test_crypto_formats import BTC, ETH, ETH_OTHER, LTC

from engine.registry import REGISTRY, SourceError
from engine.transforms import chain_common, chain_ens


class _NoWait:
    async def wait(self) -> None:
        return None


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    monkeypatch.setattr(chain_common, "pacer", lambda name, interval: _NoWait())


NAME = "ada-quill.eth"
PROFILE = {
    "name": NAME,
    "display": NAME,
    "address": ETH,
    "avatar": "https://example.org/ada.png",
    "resolver": "0x" + "12" * 20,
    "records": {
        "description": "Notes on tide pools",
        "email": "Ada@Example.org",
        "url": "https://example.com/ada",
        "location": "Example Bay",
        "com.github": "ada-quill",
        "com.twitter": "https://twitter.com/ada_quill",  # the same account as com.x: one node
        "com.x": "@ada_quill",
        "org.telegram": "https://t.me/adaquill",
        "com.discord": "ada.quill",
        "io.keybase": "not a handle!",
    },
    "chains": {"eth": ETH, "btc": BTC, "ltc": LTC, "doge": "not-an-address"},
    "fresh": 1_700_000_000_000,
    "errors": {},
}


async def test_name_to_address_and_records():
    root = ent("domain", NAME)
    async with make_ctx(routes({f"enstate.rs/n/{NAME}": json_response(PROFILE)})) as ctx:
        result = await chain_ens.ens(root, ctx)
    (note,) = [e for e in result.entities if e.id == root.id]
    assert note.props == {"name_service": "ENS", "bio": "Notes on tide pools", "resolver": "0x" + "12" * 20}
    assert note.avatar == "https://example.org/ada.png" and note.url == f"https://app.ens.domains/{NAME}"
    addresses = {e.value: e for e in by_type(result.entities, "crypto")}
    assert addresses[ETH].confidence == "confirmed" and addresses[ETH].props == {"chain": "Ethereum"}
    assert "resolves to" in addresses[ETH].method
    assert addresses[BTC].confidence == "likely" and addresses[BTC].props == {"chain": "Bitcoin"}
    assert addresses[LTC].props == {"chain": "Litecoin"} and set(addresses) == {ETH, BTC, LTC}
    edges = {(e.source, e.target, e.label) for e in result.edges}
    assert (root.id, addresses[ETH].id, "resolves to") in edges and (root.id, addresses[BTC].id, "address record") in edges
    (email,) = by_type(result.entities, "email")
    assert email.value == "ada@example.org" and email.confidence == "likely" and "ENS email record" in email.method
    assert [u.value for u in by_type(result.entities, "url")] == ["https://example.com/ada"]
    assert [p.value for p in by_type(result.entities, "location")] == ["Example Bay"]
    accounts = {a.value: a for a in by_type(result.entities, "account")}
    assert set(accounts) == {"https://github.com/ada-quill", "https://x.com/ada_quill", "https://t.me/adaquill"}
    assert accounts["https://github.com/ada-quill"].props == {"platform": "GitHub", "category": "Developer", "username": "ada-quill"}
    assert accounts["https://github.com/ada-quill"].confidence == "likely"
    handles = {u.value for u in by_type(result.entities, "username")}
    assert handles == {"ada-quill", "ada_quill", "adaquill", "ada.quill"}
    for e in result.entities:
        if e.id != root.id:
            assert e.confidence and e.method, e


async def test_address_to_its_primary_name():
    root = ent("crypto", ETH)
    async with make_ctx(routes({f"enstate.rs/a/{ETH}": json_response(PROFILE)})) as ctx:
        result = await chain_ens.ens(root, ctx)
    (name,) = by_type(result.entities, "domain")
    assert name.value == NAME and name.confidence == "confirmed" and "points back" in name.method
    assert name.url == f"https://app.ens.domains/{NAME}" and name.avatar == "https://example.org/ada.png"
    assert (root.id, name.id, "ENS name") in {(e.source, e.target, e.label) for e in result.edges}
    # the records hang off the name, not the address
    assert all(e.source == name.id for e in result.edges if e.label in ("email", "linked account", "address record"))


async def test_a_primary_name_that_does_not_point_back_is_left_out():
    claimed = {**PROFILE, "address": ETH_OTHER}
    async with make_ctx(routes({f"enstate.rs/a/{ETH}": json_response(claimed)})) as ctx:
        result = await chain_ens.ens(ent("crypto", ETH), ctx)
    assert result.entities == [] and "does not point back" in result.note


async def test_ensdata_answers_when_enstate_fails():
    ensdata = {
        "address": ETH,
        "ens": NAME,
        "ens_primary": NAME,
        "avatar_url": "https://example.org/ada.png",
        "github": "ada-quill",
        "twitter": "ada_quill",
        "email": "ada@example.org",
        "resolverAddress": "0x" + "34" * 20,
    }
    handler = routes({f"enstate.rs/n/{NAME}": httpx.Response(503), f"api.ensdata.net/{NAME}": json_response(ensdata)})
    async with make_ctx(handler) as ctx:
        result = await chain_ens.ens(ent("domain", NAME), ctx)
    assert "used ENSData" in result.note
    (address,) = by_type(result.entities, "crypto")
    assert address.value == ETH and "ENSData" in address.method
    assert {a.value for a in by_type(result.entities, "account")} == {"https://github.com/ada-quill", "https://x.com/ada_quill"}


async def test_unknown_names_and_failures():
    async with make_ctx(routes({})) as ctx:  # 404 everywhere
        assert (await chain_ens.ens(ent("domain", "nobody-here.eth"), ctx)).entities == []
        assert (await chain_ens.ens(ent("crypto", ETH), ctx)).entities == []
    empty = {"name": NAME, "address": None, "records": {}, "chains": {}}
    async with make_ctx(routes({f"enstate.rs/n/{NAME}": json_response(empty)})) as ctx:
        assert (await chain_ens.ens(ent("domain", NAME), ctx)).entities == []
    down = routes({f"enstate.rs/n/{NAME}": httpx.Response(502), f"api.ensdata.net/{NAME}": httpx.Response(500)})
    async with make_ctx(down) as ctx:
        with pytest.raises(SourceError, match="enstate.rs"):
            await chain_ens.ens(ent("domain", NAME), ctx)


def test_which_entities_ens_takes():
    t = REGISTRY["ens"]
    assert t.applies_to(ent("domain", NAME)) and t.applies_to(ent("domain", "pay.Ada-Quill.eth"))
    assert t.applies_to(ent("crypto", ETH))
    assert not t.applies_to(ent("domain", "example.com"))
    assert not t.applies_to(ent("domain", "eth"))
    assert not t.applies_to(ent("crypto", BTC))
    assert not t.applies_to(ent("username", NAME))
    assert t.accepts == frozenset({"domain", "crypto"}) and t.network and t.needs_key is None


@pytest.mark.parametrize(
    "raw, template, handle",
    [
        ("ada-quill", "https://github.com/{}", "ada-quill"),
        ("@ada_quill", "https://x.com/{}", "ada_quill"),
        ("https://www.reddit.com/user/ada_quill/", "https://www.reddit.com/user/{}", "ada_quill"),
        ("github.com/ada-quill", "https://github.com/{}", "ada-quill"),
        ("https://example.com/ada-quill", "https://github.com/{}", None),
        ("two words", "https://github.com/{}", None),
    ],
)
def test_handles_from_records(raw, template, handle):
    assert chain_ens._handle(raw, template) == handle
