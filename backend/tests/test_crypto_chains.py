"""The blockchain sources against canned answers: Bitcoin transactions (Blockstream), Litecoin
(Litecoin Space, Blockcypher), Dogecoin (Blockcypher), TRON (TronGrid) and Solana (RPC).
Offline: every request goes to httpx.MockTransport or a stub; every address is made up."""
import json
import time

import httpx
import pytest
from conftest import FakeResolver, by_type, ent, json_response, make_ctx, routes
from test_crypto_formats import (
    BTC,
    BTC_OTHERS,
    BTC_SEGWIT,
    DOGE,
    DOGE_OTHER,
    LTC,
    LTC_OTHER,
    SOL,
    SOL_OTHER,
    TRON,
    TRON_HEX,
    TRON_OTHER,
    TRON_OTHER_HEX,
    _b58check,
    typo,
)

from engine.net import Fetched, Net
from engine.registry import REGISTRY, Ctx, SourceError, SourceLimited, SourceSkipped
from engine.settings import Settings
from engine.transforms import chain_bitcoin, chain_common, chain_dogecoin, chain_litecoin, chain_solana, chain_tron, crypto
from engine.transforms.chain_common import MAX_PARTIES, MAX_TXS, MAX_WALLETS, load_tags


class _NoWait:
    async def wait(self) -> None:
        return None


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    """No pacing between requests in these tests (test_requests_are_paced checks it), and no
    block height left over from another test."""
    monkeypatch.setattr(chain_common, "pacer", lambda name, interval: _NoWait())
    monkeypatch.setattr(chain_solana, "pacer", lambda name, interval: _NoWait())
    chain_common._TIPS.clear()
    yield
    chain_common._TIPS.clear()


@pytest.fixture
def flagged(monkeypatch, tmp_path):
    """Lists that flag two of the made-up addresses, in place of the bundled ones."""
    path = tmp_path / "tags.json"
    path.write_text(
        json.dumps(
            {
                "updated": "2026-01-01",
                "lists": {
                    "ofac": {"kind": "sanctioned", "name": "Test sanctions list", "says": "On the test sanctions list.", "addresses": [BTC_OTHERS[2], TRON_OTHER]},
                    "mix": {"kind": "mixer", "name": "Test mixer", "says": "A test mixer.", "addresses": [BTC_OTHERS[0]]},
                },
            }
        )
    )
    index = load_tags(path)
    monkeypatch.setattr(chain_common, "bundled_tags", lambda: index)
    return index


def text(body: str, status: int = 200) -> httpx.Response:
    return httpx.Response(status, text=body, headers={"content-type": "text/plain"})


def edges_of(result):
    return {(e.source, e.target, e.label) for e in result.edges}


def every_entity_is_qualified(result, root):
    for e in result.entities:
        if e.id == root.id:
            continue  # notes about the address itself
        assert e.confidence and e.method, e


# ---------------------------------------------------------------- Bitcoin (Blockstream)
def esplora_row(txid, ins, outs, *, fee=1000, height=800_000, at=1_700_000_000, coinbase=False):
    vin = [{"is_coinbase": True}] if coinbase else [{"prevout": {"scriptpubkey_address": a, "value": v}, "is_coinbase": False} for a, v in ins]
    return {
        "txid": txid,
        "vin": vin,
        "vout": [{"scriptpubkey_address": a, "value": v} if a else {"scriptpubkey_type": "op_return", "value": 0} for a, v in outs],
        "fee": fee,
        "status": {"confirmed": True, "block_height": height, "block_time": at} if height else {"confirmed": False},
    }


TX_IN, TX_OUT, TX_MINED, TX_WAITING = "a1" * 32, "b2" * 32, "c3" * 32, "d4" * 32
BLOCKSTREAM_TXS = [
    esplora_row(TX_WAITING, [(BTC_OTHERS[3], 20_000)], [(BTC, 19_000)], height=None),
    esplora_row(TX_IN, [(BTC_OTHERS[0], 30_000), (BTC_OTHERS[1], 30_000)], [(BTC, 50_000), (BTC_OTHERS[0], 9_000)]),
    esplora_row(TX_OUT, [(BTC, 100_000)], [(BTC_OTHERS[2], 60_000), (BTC, 39_000), (None, 0)], height=799_990, at=1_699_990_000),
    esplora_row(TX_MINED, [], [(BTC, 312_500_000)], coinbase=True, height=700_000, at=1_600_000_000),
]


def blockstream(rows, tip="800009"):
    return routes(
        {
            f"blockstream.info/api/address/{BTC}/txs": json_response(rows),
            "blockstream.info/api/blocks/tip/height": text(tip),
        }
    )


async def test_bitcoin_transactions_draw_the_graph():
    root = ent("crypto", BTC)
    async with make_ctx(blockstream(BLOCKSTREAM_TXS)) as ctx:
        result = await chain_bitcoin.bitcoin_txs(root, ctx)
    txs = {t.value: t for t in by_type(result.entities, "transaction")}
    assert set(txs) == {TX_IN, TX_OUT, TX_MINED, TX_WAITING}
    got_in, sent, mined, waiting = txs[TX_IN], txs[TX_OUT], txs[TX_MINED], txs[TX_WAITING]
    assert got_in.label == "0.0005 BTC received"
    assert got_in.props == {
        "chain": "bitcoin", "direction": "in", "amount": "0.0005 BTC", "fee": "0.00001 BTC",
        "block": "800000", "confirmations": "10", "counterparties": "2",
    }
    assert [(t.label, t.at) for t in got_in.times] == [("Transaction", "2023-11-14T22:13:20Z")]
    assert got_in.url == f"https://blockstream.info/tx/{TX_IN}"
    assert got_in.confidence == "confirmed" and got_in.method == "Blockstream API"
    # what left the address, less the change that came back to it
    assert sent.label == "0.00061 BTC sent" and sent.props["direction"] == "out" and sent.props["counterparties"] == "1"
    assert sent.props["confirmations"] == "20"
    assert mined.label == "3.125 BTC mined" and mined.props["coinbase"] == "yes" and "fee" not in mined.props
    assert waiting.props["status"] == "waiting to be confirmed" and waiting.props["confirmations"] == "0" and not waiting.times
    edges = edges_of(result)
    assert (root.id, got_in.id, "received") in edges and (root.id, sent.id, "sent") in edges
    wallets = {w.value: w for w in by_type(result.entities, "crypto")}
    assert set(wallets) == {BTC_OTHERS[0], BTC_OTHERS[1], BTC_OTHERS[2], BTC_OTHERS[3]}
    assert (got_in.id, wallets[BTC_OTHERS[0]].id, "from") in edges and (got_in.id, wallets[BTC_OTHERS[1]].id, "from") in edges
    assert (sent.id, wallets[BTC_OTHERS[2]].id, "to") in edges
    assert not any(e.target == root.id for e in result.edges), "change back to the address is not a counterparty"
    assert wallets[BTC_OTHERS[0]].props == {"chain": "Bitcoin"} and wallets[BTC_OTHERS[0]].confidence == "confirmed"
    every_entity_is_qualified(result, root)
    assert result.note is None


async def test_bitcoin_graph_is_capped():
    many_parties = [(_b58check(0x00, 0x60 + i), 1_000) for i in range(8)]
    rows = [esplora_row(f"{i:02x}" * 32, [(BTC, 10_000)], many_parties) for i in range(MAX_TXS + 2)]
    async with make_ctx(blockstream(rows)) as ctx:
        result = await chain_bitcoin.bitcoin_txs(ent("crypto", BTC), ctx)
    txs = by_type(result.entities, "transaction")
    assert len(txs) == MAX_TXS and all(t.props["counterparties"] == "8" for t in txs)
    assert len(by_type(result.entities, "crypto")) == MAX_PARTIES
    assert sum(1 for e in result.edges if e.label == "to") == MAX_TXS * MAX_PARTIES
    assert result.note == f"Showing the {MAX_TXS} most recent transactions; the address has more."

    distinct = [esplora_row(f"{i:02x}" * 32, [(BTC, 10_000)], [(_b58check(0x00, 0x70 + i * 8 + j), 1_000) for j in range(8)]) for i in range(MAX_TXS)]
    async with make_ctx(blockstream(distinct)) as ctx:
        result = await chain_bitcoin.bitcoin_txs(ent("crypto", BTC), ctx)
    assert len(by_type(result.entities, "crypto")) == MAX_WALLETS
    assert result.note is None


async def test_flagged_counterparties_are_reported(flagged):
    root = ent("crypto", BTC)
    async with make_ctx(blockstream(BLOCKSTREAM_TXS)) as ctx:
        result = await chain_bitcoin.bitcoin_txs(root, ctx)
    wallets = {w.value: w for w in by_type(result.entities, "crypto") if w.id != root.id}
    (sanctioned,) = wallets[BTC_OTHERS[2]].findings
    assert (sanctioned.label, sanctioned.severity, sanctioned.source) == ("Sanctioned address", "high", "Test sanctions list")
    assert sanctioned.value == "On the test sanctions list."
    (mixer,) = wallets[BTC_OTHERS[0]].findings
    assert (mixer.label, mixer.severity) == ("Mixer", "medium")
    assert not wallets[BTC_OTHERS[1]].findings
    notes = [e for e in result.entities if e.id == root.id]
    found = {(f.label, f.value, f.severity) for n in notes for f in n.findings}
    assert ("Sent to a sanctioned address", BTC_OTHERS[2], "medium") in found
    assert ("Received from a mixer", BTC_OTHERS[0], "low") in found


async def test_bitcoin_without_block_height_still_works_and_bech32_is_lowercased():
    seen = []

    def txs(request):
        seen.append(request.url.path)
        return json_response([esplora_row(TX_IN, [(BTC_OTHERS[0], 30_000)], [(BTC_SEGWIT, 20_000)])])

    handler = routes({f"blockstream.info/api/address/{BTC_SEGWIT}/txs": txs, "blockstream.info/api/blocks/tip/height": text("busy", 503)})
    async with make_ctx(handler) as ctx:
        result = await chain_bitcoin.bitcoin_txs(ent("crypto", BTC_SEGWIT.upper()), ctx)
    (tx,) = by_type(result.entities, "transaction")
    assert tx.label == "0.0002 BTC received" and "confirmations" not in tx.props and tx.props["block"] == "800000"
    assert seen == [f"/api/address/{BTC_SEGWIT}/txs"]


async def test_bitcoin_typo_is_caught_before_any_request():
    def nothing(request):
        raise AssertionError("no request should be made")

    async with make_ctx(nothing) as ctx:
        with pytest.raises(SourceError, match="checksum does not match"):
            await chain_bitcoin.bitcoin_txs(ent("crypto", typo(BTC)), ctx)
        with pytest.raises(SourceError, match="checksum does not match"):
            await crypto.crypto(ent("crypto", typo(BTC)), ctx)


async def test_bitcoin_rate_limit_and_empty_history():
    async with make_ctx(routes({f"blockstream.info/api/address/{BTC}/txs": httpx.Response(429)})) as ctx:
        with pytest.raises(SourceLimited):
            await chain_bitcoin.bitcoin_txs(ent("crypto", BTC), ctx)
    async with make_ctx(blockstream([])) as ctx:
        result = await chain_bitcoin.bitcoin_txs(ent("crypto", BTC), ctx)
    assert result.entities == [] and result.edges == []


async def test_a_cut_off_transaction_list_keeps_the_whole_records():
    body = json.dumps([esplora_row(TX_IN, [(BTC_OTHERS[0], 1)], [(BTC, 1)]), esplora_row(TX_OUT, [(BTC, 1)], [(BTC_OTHERS[1], 1)])])
    async with make_ctx(routes({"example.org/txs": httpx.Response(200, text=body)})) as ctx:
        rows = await chain_common.get_json(ctx, "test", 0, "https://example.org/txs", "Test", max_bytes=len(body) - 40)
    assert [r["txid"] for r in rows] == [TX_IN]


async def test_requests_are_paced(monkeypatch):
    monkeypatch.undo()  # the real pacer
    stamps = []

    def handler(request):
        stamps.append(time.monotonic())
        return text("1")

    async with make_ctx(routes({"example.org/a": handler})) as ctx:
        for _ in range(3):
            await chain_common.paced_get(ctx, "pace-test", 0.1, "https://example.org/a")
    assert stamps[2] - stamps[0] >= 0.19


# ---------------------------------------------------------------- Litecoin
LTC_TX = esplora_row("e5" * 32, [(LTC_OTHER, 250_000_000)], [(LTC, 150_000_000), (LTC_OTHER, 99_000_000)], height=2_500_000, at=1_650_000_000)


def litecoin_space(stats, rows, tip="2500004"):
    return {
        f"litecoinspace.org/api/address/{LTC}": json_response({"address": LTC, "chain_stats": stats, "mempool_stats": {}}),
        f"litecoinspace.org/api/address/{LTC}/txs": json_response(rows),
        "litecoinspace.org/api/blocks/tip/height": text(tip),
    }


async def test_litecoin_balance_and_transactions():
    root = ent("crypto", LTC)
    stats = {"funded_txo_sum": 150_000_000, "spent_txo_sum": 0, "tx_count": 1}
    async with make_ctx(routes(litecoin_space(stats, [LTC_TX]))) as ctx:
        result = await chain_litecoin.litecoin(root, ctx)
    (note,) = [e for e in result.entities if e.id == root.id]
    assert note.props == {"chain": "Litecoin", "balance": "1.5 LTC", "received": "1.5 LTC", "sent": "0 LTC", "transactions": "1"}
    assert note.findings[0].label == "Balance" and note.findings[0].value == "1.5 LTC"
    assert {t.label: t.at for t in note.times} == {"First transaction": "2022-04-15T05:20:00Z"}
    assert note.url == f"https://litecoinspace.org/address/{LTC}"
    (tx,) = by_type(result.entities, "transaction")
    assert tx.label == "1.5 LTC received" and tx.props["chain"] == "litecoin" and tx.props["confirmations"] == "5"
    assert tx.url == f"https://litecoinspace.org/tx/{'e5' * 32}" and tx.method == "Litecoin Space API"
    (wallet,) = [e for e in by_type(result.entities, "crypto") if e.id != root.id]
    assert wallet.value == LTC_OTHER and wallet.props["chain"] == "Litecoin"
    every_entity_is_qualified(result, root)
    assert result.note is None


def blockcypher_full(address, *, txs, balance=150_000_000, n_tx=None, more=False):
    return {
        "address": address,
        "total_received": balance,
        "total_sent": 0,
        "balance": balance,
        "final_balance": balance,
        "n_tx": len(txs) if n_tx is None else n_tx,
        "final_n_tx": len(txs) if n_tx is None else n_tx,
        "hasMore": more,
        "txs": txs,
    }


def blockcypher_tx(txid, ins, outs, *, height=4_000_000, when="2021-05-08T10:00:00Z", fees=100_000, confirmations=7):
    return {
        "hash": txid,
        "block_height": height,
        "confirmed": when if height >= 0 else None,
        "fees": fees,
        "confirmations": confirmations if height >= 0 else 0,
        "vin_sz": len(ins),
        "inputs": [{"addresses": [a], "output_value": v, "script_type": "pay-to-pubkey-hash"} for a, v in ins],
        "outputs": [{"addresses": [a], "value": v, "script_type": "pay-to-pubkey-hash"} for a, v in outs],
    }


async def test_litecoin_falls_back_to_blockcypher():
    tx = blockcypher_tx("f6" * 32, [(LTC, 200_000_000)], [(LTC_OTHER, 150_000_000), (LTC, 49_900_000)])
    handler = routes(
        {
            f"litecoinspace.org/api/address/{LTC}": httpx.Response(503),
            f"api.blockcypher.com/v1/ltc/main/addrs/{LTC}/full": json_response(blockcypher_full(LTC, txs=[tx], balance=49_900_000)),
        }
    )
    async with make_ctx(handler) as ctx:
        result = await chain_litecoin.litecoin(ent("crypto", LTC), ctx)
    (t,) = by_type(result.entities, "transaction")
    assert t.label == "1.501 LTC sent" and t.props["fee"] == "0.001 LTC" and t.method == "Blockcypher API"
    assert t.url == f"https://live.blockcypher.com/ltc/tx/{'f6' * 32}/"
    assert "used Blockcypher" in result.note and "Litecoin Space" in result.note


async def test_litecoin_both_down_is_the_first_error_and_unknown_is_empty():
    handler = routes({f"litecoinspace.org/api/address/{LTC}": httpx.Response(429), f"api.blockcypher.com/v1/ltc/main/addrs/{LTC}/full": httpx.Response(500)})
    async with make_ctx(handler) as ctx:
        with pytest.raises(SourceLimited, match="Litecoin Space"):
            await chain_litecoin.litecoin(ent("crypto", LTC), ctx)
    async with make_ctx(routes({f"litecoinspace.org/api/address/{LTC}": httpx.Response(400, text="Invalid Litecoin address")})) as ctx:
        result = await chain_litecoin.litecoin(ent("crypto", LTC), ctx)
    assert result.entities == []


# ---------------------------------------------------------------- Dogecoin
async def test_dogecoin_balance_and_transactions():
    root = ent("crypto", DOGE)
    rows = [
        blockcypher_tx("0a" * 32, [(DOGE_OTHER, 1_000_000_000_00)], [(DOGE, 42_000_000_000)], when="2021-05-08T10:00:00Z"),
        blockcypher_tx("0b" * 32, [(DOGE, 42_000_000_000)], [(DOGE_OTHER, 41_000_000_000)], height=-1),
    ]
    data = blockcypher_full(DOGE, txs=rows, balance=0, n_tx=40, more=True)
    async with make_ctx(routes({f"api.blockcypher.com/v1/doge/main/addrs/{DOGE}/full": json_response(data)})) as ctx:
        result = await chain_dogecoin.dogecoin(root, ctx)
    (note,) = [e for e in result.entities if e.id == root.id]
    assert note.props["balance"] == "0 DOGE" and note.props["transactions"] == "40"
    assert {t.label for t in note.times} == {"Latest transaction"}
    txs = {t.value: t for t in by_type(result.entities, "transaction")}
    assert txs["0a" * 32].label == "420 DOGE received" and txs["0a" * 32].props["confirmations"] == "7"
    assert txs["0b" * 32].label == "420 DOGE sent" and txs["0b" * 32].props["status"] == "waiting to be confirmed"
    assert result.note == "Showing the 2 most recent transactions; the address has more."
    every_entity_is_qualified(result, root)


async def test_dogecoin_rate_limit():
    async with make_ctx(routes({f"api.blockcypher.com/v1/doge/main/addrs/{DOGE}/full": json_response({"error": "Limits reached."}, 429)})) as ctx:
        with pytest.raises(SourceLimited, match="Blockcypher"):
            await chain_dogecoin.dogecoin(ent("crypto", DOGE), ctx)


# ---------------------------------------------------------------- TRON
USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
FAKE_USDT = _b58check(0x41, 0x99)


def tron_routes(account_rows, plain, tokens):
    meta = {"page_size": 20}
    return routes(
        {
            f"api.trongrid.io/v1/accounts/{TRON}": json_response({"data": account_rows, "success": True, "meta": meta}),
            f"api.trongrid.io/v1/accounts/{TRON}/transactions": json_response({"data": plain, "success": True, "meta": meta}),
            f"api.trongrid.io/v1/accounts/{TRON}/transactions/trc20": json_response({"data": tokens, "success": True, "meta": meta}),
        }
    )


def trx_row(txid, owner_hex, to_hex, amount, at, kind="TransferContract", result="SUCCESS"):
    return {
        "txID": txid,
        "blockNumber": 60_000_000,
        "block_timestamp": at,
        "ret": [{"contractRet": result, "fee": 1_100_000}],
        "raw_data": {"contract": [{"type": kind, "parameter": {"value": {"amount": amount, "owner_address": owner_hex, "to_address": to_hex}}}]},
    }


def trc20_row(txid, sender, receiver, value, at, contract=USDT, symbol="USDT"):
    return {
        "transaction_id": txid,
        "token_info": {"symbol": symbol, "address": contract, "decimals": 6, "name": "Tether USD"},
        "block_timestamp": at,
        "from": sender,
        "to": receiver,
        "type": "Transfer",
        "value": str(value),
    }


async def test_tron_balance_and_transfers(flagged):
    root = ent("crypto", TRON)
    account = [{"address": TRON_HEX, "balance": 12_500_000, "create_time": 1_600_000_000_000, "latest_opration_time": 1_700_000_500_000, "trc20": [{USDT: "250000000"}, {FAKE_USDT: "999"}]}]
    plain = [
        trx_row("1a" * 32, TRON_OTHER_HEX, TRON_HEX, 5_000_000, 1_700_000_000_000),
        trx_row("1b" * 32, TRON_HEX, TRON_OTHER_HEX, 1_000_000, 1_699_000_000_000, kind="TriggerSmartContract"),
    ]
    tokens = [
        trc20_row("2a" * 32, TRON, TRON_OTHER, 100_000_000, 1_700_000_100_000),
        trc20_row("2b" * 32, TRON_OTHER, TRON, 0, 1_700_000_200_000),  # zero value: address poisoning
        trc20_row("2c" * 32, TRON_OTHER, TRON, 5_000_000, 1_700_000_300_000, contract=FAKE_USDT),  # look-alike token
    ]
    async with make_ctx(tron_routes(account, plain, tokens)) as ctx:
        result = await chain_tron.tron(root, ctx)
    notes = [e for e in result.entities if e.id == root.id]
    props = {k: v for n in notes for k, v in n.props.items()}
    assert props["balance"] == "12.5 TRX" and props["tokens"] == "250 USDT" and props["chain"] == "TRON"
    times = {t.label: t.at for n in notes for t in n.times}
    assert times == {"Account created": "2020-09-13T12:26:40Z", "Latest transaction": "2023-11-14T22:21:40Z"}
    txs = {t.value: t for t in by_type(result.entities, "transaction")}
    assert set(txs) == {"1a" * 32, "2a" * 32}
    assert txs["1a" * 32].label == "5 TRX received" and txs["1a" * 32].props["fee"] == "1.1 TRX"
    assert txs["2a" * 32].label == "100 USDT sent" and txs["2a" * 32].props["chain"] == "tron"
    assert "status" not in txs["2a" * 32].props and "confirmations" not in txs["2a" * 32].props
    assert txs["2a" * 32].url == f"https://tronscan.org/#/transaction/{'2a' * 32}"
    (wallet,) = [e for e in by_type(result.entities, "crypto") if e.id != root.id]
    assert wallet.value == TRON_OTHER and wallet.findings[0].label == "Sanctioned address"
    found = {(f.label, f.severity) for n in notes for f in n.findings}
    assert ("Received from a sanctioned address", "medium") in found and ("Sent to a sanctioned address", "medium") in found
    every_entity_is_qualified(result, root)


async def test_tron_unused_account_and_rate_limit():
    async with make_ctx(tron_routes([], [], [])) as ctx:
        result = await chain_tron.tron(ent("crypto", TRON), ctx)
    assert result.entities == [] and "never been used" in result.note
    limited = routes({f"api.trongrid.io/v1/accounts/{TRON}": json_response({"success": False, "error": "request rate exceeded the allowed_rps(3), and the query server is suspended for 1s"}, 403)})
    async with make_ctx(limited) as ctx:
        with pytest.raises(SourceLimited):
            await chain_tron.tron(ent("crypto", TRON), ctx)
    broken = routes({f"api.trongrid.io/v1/accounts/{TRON}": json_response({"success": False, "error": "account address is invalid"}, 400)})
    async with make_ctx(broken) as ctx:
        with pytest.raises(SourceError, match="TronGrid: account address is invalid"):
            await chain_tron.tron(ent("crypto", TRON), ctx)
    throttled = routes({f"api.trongrid.io/v1/accounts/{TRON}": json_response({"success": False, "Error": "exceed the frequency limit"})})
    async with make_ctx(throttled) as ctx:
        with pytest.raises(SourceLimited):
            await chain_tron.tron(ent("crypto", TRON), ctx)


# ---------------------------------------------------------------- Solana
SIG_SEND = chain_common.b58encode(bytes([7]) * 64)
SIG_USDC = chain_common.b58encode(bytes([8]) * 64)
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
SYSTEM = "1" * 32


def token_balance(owner, amount, index):
    return {"accountIndex": index, "mint": USDC, "owner": owner, "uiTokenAmount": {"amount": str(amount), "decimals": 6}}


SOLANA_TXS = {
    SIG_SEND: {
        "slot": 250_000_000,
        "blockTime": 1_700_000_100,
        "meta": {"err": None, "fee": 5000, "preBalances": [2_000_000_000, 0, 1], "postBalances": [1_499_995_000, 500_000_000, 1], "preTokenBalances": [], "postTokenBalances": []},
        "transaction": {"message": {"accountKeys": [{"pubkey": SOL, "signer": True}, {"pubkey": SOL_OTHER}, {"pubkey": SYSTEM}]}},
    },
    SIG_USDC: {
        "slot": 249_000_000,
        "blockTime": 1_699_000_000,
        "meta": {
            "err": None,
            "fee": 5000,
            "preBalances": [10_000_000, 2_039_280, 2_039_280],
            "postBalances": [9_995_000, 2_039_280, 2_039_280],
            "preTokenBalances": [token_balance(SOL_OTHER, 100_000_000, 1), token_balance(SOL, 0, 2)],
            "postTokenBalances": [token_balance(SOL_OTHER, 75_000_000, 1), token_balance(SOL, 25_000_000, 2)],
        },
        "transaction": {"message": {"accountKeys": [{"pubkey": SOL_OTHER, "signer": True}, {"pubkey": "x" * 10}, {"pubkey": "y" * 10}]}},
    },
}


class PostNet:
    """Stands in for Net once it can send POST requests: answers JSON-RPC calls by method."""

    def __init__(self, answers):
        self.answers = answers
        self.calls = []

    async def get(self, *args, **kwargs):
        raise AssertionError("the Solana source only posts")

    async def post(self, url, *, json, headers=None):
        assert url == chain_solana.SOLANA_RPC and headers["Content-Type"] == "application/json"
        self.calls.append(json["method"])
        answer = self.answers[json["method"]]
        result = answer(json["params"]) if callable(answer) else answer
        if isinstance(result, httpx.Response):
            return Fetched(url=url, status=result.status_code, headers=result.headers, body=result.content)
        body = __import__("json").dumps({"jsonrpc": "2.0", "id": 1, "result": result}).encode()
        return Fetched(url=url, status=200, headers=httpx.Headers({"content-type": "application/json"}), body=body)


def solana_ctx(answers):
    return Ctx(net=PostNet(answers), dns=FakeResolver(), settings=Settings(timeout=5.0))


async def test_solana_balance_and_transactions():
    root = ent("crypto", SOL)
    ctx = solana_ctx(
        {
            "getBalance": {"context": {"slot": 1}, "value": 1_499_995_000},
            "getSignaturesForAddress": [
                {"signature": SIG_SEND, "slot": 250_000_000, "blockTime": 1_700_000_100, "err": None},
                {"signature": SIG_USDC, "slot": 249_000_000, "blockTime": 1_699_000_000, "err": None},
            ],
            "getTransaction": lambda params: SOLANA_TXS[params[0]],
        }
    )
    result = await chain_solana.solana(root, ctx)
    assert ctx.net.calls == ["getBalance", "getSignaturesForAddress", "getTransaction", "getTransaction"]
    (note,) = [e for e in result.entities if e.id == root.id]
    assert note.props["balance"] == "1.499995 SOL" and note.props["transactions"] == "2" and note.props["chain"] == "Solana"
    txs = {t.value: t for t in by_type(result.entities, "transaction")}
    assert txs[SIG_SEND].label == "0.5 SOL sent" and txs[SIG_SEND].props["fee"] == "0.000005 SOL"
    assert txs[SIG_USDC].label == "25 USDC received" and txs[SIG_USDC].props["block"] == "249000000"
    assert txs[SIG_SEND].url == f"https://explorer.solana.com/tx/{SIG_SEND}"
    (wallet,) = [e for e in by_type(result.entities, "crypto") if e.id != root.id]
    assert wallet.value == SOL_OTHER
    assert {e.label for e in result.edges} == {"sent", "received", "to", "from"}
    every_entity_is_qualified(result, root)


async def test_solana_leaves_out_a_transaction_in_a_newer_format():
    """Seen live: one version-1 transaction made the RPC refuse it, and the whole lookup failed."""
    refused = httpx.Response(
        200,
        json={"jsonrpc": "2.0", "id": 1, "error": {"code": -32015, "message": "Transaction version (1) is not supported by the requesting client."}},
    )
    ctx = solana_ctx(
        {
            "getBalance": {"context": {"slot": 1}, "value": 1_499_995_000},
            "getSignaturesForAddress": [
                {"signature": SIG_SEND, "slot": 250_000_000, "blockTime": 1_700_000_100, "err": None},
                {"signature": SIG_USDC, "slot": 249_000_000, "blockTime": 1_699_000_000, "err": None},
            ],
            "getTransaction": lambda params: refused if params[0] == SIG_USDC else SOLANA_TXS[params[0]],
        }
    )
    result = await chain_solana.solana(ent("crypto", SOL), ctx)
    assert {t.value for t in by_type(result.entities, "transaction")} == {SIG_SEND}
    assert result.note.lower().endswith("left out 1 transaction the rpc would not return in a format vantage reads")
    other = solana_ctx({**ctx.net.answers, "getTransaction": lambda p: httpx.Response(200, json={"jsonrpc": "2.0", "id": 1, "error": {"code": -32000, "message": "node is behind"}})})
    with pytest.raises(SourceError, match="node is behind"):
        await chain_solana.solana(ent("crypto", SOL), other)


async def test_solana_errors():
    limited = solana_ctx({"getBalance": httpx.Response(429)})
    with pytest.raises(SourceLimited):
        await chain_solana.solana(ent("crypto", SOL), limited)
    failing = solana_ctx({"getBalance": lambda p: None, "getSignaturesForAddress": []})
    assert (await chain_solana.solana(ent("crypto", SOL), failing)).entities == []

    class GetOnly:  # a Net that cannot post, as engine/net.py is today
        async def get(self, *args, **kwargs):
            raise AssertionError("not asked")

    with pytest.raises(SourceSkipped, match="POST"):
        await chain_solana.solana(ent("crypto", SOL), Ctx(net=GetOnly(), dns=FakeResolver(), settings=Settings()))


def test_solana_is_offered_only_when_the_engine_can_post():
    assert ("solana" in REGISTRY) == callable(getattr(Net, "post", None))


# ---------------------------------------------------------------- a whole run
async def test_a_run_on_a_bitcoin_address(flagged):
    """The real sources inside the engine's run: everything lands on the board, nothing fails."""
    from contextlib import asynccontextmanager

    from engine.runner import Run, RunConfig

    handler = routes(
        {
            f"blockchain.info/rawaddr/{BTC}": json_response({"final_balance": 50_000, "total_received": 150_000, "total_sent": 100_000, "n_tx": 1, "txs": [{"time": 1_700_000_000}]}),
            f"blockstream.info/api/address/{BTC}/txs": json_response(BLOCKSTREAM_TXS),
            "blockstream.info/api/blocks/tip/height": text("800009"),
        }
    )

    @asynccontextmanager
    async def ctx_factory():
        async with make_ctx(handler) as ctx:
            yield ctx

    sources = [REGISTRY[s] for s in ("crypto", "bitcoin_txs", "crypto_tags", "ens", "litecoin")]
    root = ent("crypto", BTC, seed=True, depth=0)
    events = [ev async for ev in Run(root, sources, RunConfig(depth=1), ctx_factory).stream()]
    states = {ev["source_id"]: ev["state"] for ev in events if ev.get("event") == "source" and ev.get("state") not in ("queued", "running")}
    assert states == {"crypto": "done", "bitcoin_txs": "done", "crypto_tags": "empty"}
    board = {e["id"]: e for ev in events if ev.get("event") == "batch" for e in ev["entities"]}
    edges = [ed for ev in events if ev.get("event") == "batch" for ed in ev["edges"]]
    assert sum(1 for e in board.values() if e["type"] == "transaction") == 4
    assert all(ed["source"] in board or ed["source"] == root.id for ed in edges)
    assert all(ed["target"] in board for ed in edges)
    findings = {f["label"] for f in board[root.id]["findings"]}
    assert {"Balance", "Sent to a sanctioned address", "Received from a mixer"} <= findings
