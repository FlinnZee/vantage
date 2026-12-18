"""Hardening of the crypto sources: answers of the wrong shape, planted counterparties and
transaction ids, impossible amounts, oversized ENS profiles, and shared Blockstream requests.
Offline; the addresses are the made-up ones from test_crypto_formats.
"""
from decimal import Decimal

import httpx
import pytest
from conftest import by_type, ent, json_response, make_ctx, routes
from test_crypto_chains import blockstream, esplora_row, text
from test_crypto_formats import BTC, BTC_OTHERS, BTC_SEGWIT, DOGE, LTC, LTC_SEGWIT, SOL, TRON, TRON_HEX

from engine.registry import SourceError
from engine.transforms import chain_bitcoin, chain_common, chain_dogecoin, chain_ens, chain_solana, chain_tron, crypto


class _NoWait:
    async def wait(self) -> None:
        return None


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    monkeypatch.setattr(chain_common, "pacer", lambda name, interval: _NoWait())
    chain_common._TIPS.clear()
    yield
    chain_common._TIPS.clear()


TXID = "a1" * 32
CONFIRMED = {"confirmed": True, "block_height": 10, "block_time": 1_700_000_000}


# ---------------------------------------------------------------- answers of the wrong shape
@pytest.mark.parametrize(
    "row",
    [
        {"txid": TXID, "vin": 5, "vout": 7},
        {"txid": TXID, "vin": [{"prevout": "x"}], "vout": [{"scriptpubkey_address": BTC, "value": 5}]},
        {"txid": TXID, "vin": [], "vout": [{"scriptpubkey_address": BTC, "value": 5}], "status": [1]},
        {"txid": TXID, "vin": [{"prevout": {"scriptpubkey_address": BTC_OTHERS[0], "value": "x"}}], "vout": "y"},
    ],
)
async def test_esplora_rows_of_the_wrong_shape_do_not_crash(row):
    async with make_ctx(blockstream([row, 5, "x", None])) as ctx:
        result = await chain_bitcoin.bitcoin_txs(ent("crypto", BTC), ctx)
    assert all(e.type in ("transaction", "crypto") for e in result.entities)


@pytest.mark.parametrize(
    "txs",
    [
        [{"hash": TXID, "inputs": 5}],
        [{"hash": TXID, "inputs": [{"addresses": 5}], "outputs": [{"addresses": "x"}]}],
        {"a": 1},
        [5, None, {"hash": 7}],
    ],
)
async def test_blockcypher_rows_of_the_wrong_shape_do_not_crash(txs):
    answer = json_response({"final_balance": 1, "txs": txs})
    async with make_ctx(routes({f"api.blockcypher.com/v1/doge/main/addrs/{DOGE}/full": answer})) as ctx:
        await chain_dogecoin.dogecoin(ent("crypto", DOGE), ctx)


def tron_answers(account, plain, tokens):
    return routes(
        {
            f"api.trongrid.io/v1/accounts/{TRON}": json_response(account),
            f"api.trongrid.io/v1/accounts/{TRON}/transactions": json_response(plain),
            f"api.trongrid.io/v1/accounts/{TRON}/transactions/trc20": json_response(tokens),
        }
    )


@pytest.mark.parametrize(
    "account, plain, tokens",
    [
        ({"data": [{"balance": 1, "trc20": 5}]}, {"data": []}, {"data": []}),
        ({"data": [{"balance": 1}]}, {"data": [{"txID": TXID, "raw_data": {"contract": [{"type": "TransferContract", "parameter": "x"}]}}]}, {"data": []}),
        ({"data": [{"balance": 1}]}, {"data": [{"txID": TXID, "raw_data": {"contract": [{"type": "TransferContract", "parameter": {"value": [1]}}]}}]}, {"data": []}),
        ({"data": [{"balance": 1}]}, {"data": 5}, {"data": "x"}),
        ({"data": [{"balance": 1}]}, {"data": [{"txID": TXID, "raw_data": "x", "ret": 5}]}, {"data": [{"transaction_id": TXID, "token_info": [1]}]}),
    ],
)
async def test_trongrid_answers_of_the_wrong_shape_do_not_crash(account, plain, tokens):
    async with make_ctx(tron_answers(account, plain, tokens)) as ctx:
        result = await chain_tron.tron(ent("crypto", TRON), ctx)
    assert not by_type(result.entities, "transaction")


def test_solana_transactions_of_the_wrong_shape_are_skipped():
    sig = {"signature": chain_common.b58encode(bytes([7]) * 64), "slot": 5, "blockTime": 1_700_000_000}
    for detail in ({"meta": {"preTokenBalances": 5}}, {"transaction": {"message": [1]}}, {"meta": {"postTokenBalances": [{"mint": "x", "uiTokenAmount": "y"}]}}, 5):
        assert len(chain_common.each(chain_solana.solana_tx, [sig], detail, SOL)) == 1
    assert chain_common.each(chain_solana.solana_tx, [{"no": "signature"}], {}, SOL) == []


# ---------------------------------------------------------------- planted counterparties and ids
async def test_counterparties_that_are_not_addresses_never_become_wallets():
    planted = ["javascript:alert(1)", "x" * 50_000, "someone@example.com", "<img src=x onerror=alert(1)>", LTC, LTC_SEGWIT, BTC_OTHERS[0]]
    row = {"txid": TXID, "vin": [{"prevout": {"scriptpubkey_address": p, "value": 10}} for p in planted], "vout": [{"scriptpubkey_address": BTC, "value": 70}], "status": CONFIRMED}
    async with make_ctx(blockstream([row])) as ctx:
        result = await chain_bitcoin.bitcoin_txs(ent("crypto", BTC), ctx)
    assert [w.value for w in by_type(result.entities, "crypto")] == [BTC_OTHERS[0]]
    (tx,) = by_type(result.entities, "transaction")
    assert tx.props["counterparties"] == "1"


async def test_transaction_ids_that_are_not_ids_never_become_nodes():
    rows = [
        {"txid": "../../evil?x=" + "y" * 20_000, "vin": [], "vout": [{"scriptpubkey_address": BTC, "value": 40}], "status": CONFIRMED},
        {"txid": "<b>" + "a" * 61, "vin": [], "vout": [{"scriptpubkey_address": BTC, "value": 40}], "status": CONFIRMED},
        esplora_row(TXID, [(BTC_OTHERS[1], 50)], [(BTC, 40)]),
    ]
    async with make_ctx(blockstream(rows)) as ctx:
        result = await chain_bitcoin.bitcoin_txs(ent("crypto", BTC), ctx)
    assert [t.value for t in by_type(result.entities, "transaction")] == [TXID]


def test_party_and_txid_checks():
    assert chain_common.party_ok("bitcoin", BTC) and chain_common.party_ok("bitcoin", BTC_SEGWIT)
    assert not chain_common.party_ok("bitcoin", LTC_SEGWIT)  # a valid ltc1 address is not a Bitcoin one
    assert chain_common.party_ok("litecoin", LTC) and chain_common.party_ok("litecoin", LTC_SEGWIT)
    assert chain_common.party_ok("litecoin", chain_common.b58check_encode(bytes([0x05]) + bytes([0x21]) * 20))  # old "3..." P2SH
    assert chain_common.party_ok("tron", TRON) and not chain_common.party_ok("tron", TRON_HEX)
    assert chain_common.party_ok("solana", SOL) and not chain_common.party_ok("solana", "1" * 32 + "x")
    assert not chain_common.party_ok("bitcoin", 5) and not chain_common.party_ok("bitcoin", BTC + "x" * 100)
    assert chain_common.txid_ok("bitcoin", TXID) and not chain_common.txid_ok("bitcoin", TXID + "a")
    assert chain_common.txid_ok("solana", chain_common.b58encode(bytes([7]) * 64)) and not chain_common.txid_ok("solana", TXID)


def test_bech32_addresses_belong_to_the_chain_their_prefix_names():
    assert chain_common.address_problem("bitcoin", LTC_SEGWIT) == "This is not a Bitcoin address."
    assert chain_common.address_problem("litecoin", BTC_SEGWIT) == "This is not a Litecoin address."
    assert chain_common.address_problem("bitcoin", BTC_SEGWIT) is None and chain_common.address_problem("litecoin", LTC_SEGWIT) is None
    assert "checksum" in chain_common.address_problem("bitcoin", BTC_SEGWIT[:-1] + ("q" if BTC_SEGWIT[-1] != "q" else "p"))


# ---------------------------------------------------------------- amounts
@pytest.mark.parametrize("raw", ["NaN", "Infinity", "-Infinity", "1e400", "1e30", 10**29, "1.5", "1e-400", "lots", None, True])
def test_impossible_amounts_are_left_out(raw):
    assert chain_common.units(raw, 8) is None


def test_amounts_that_are_fine():
    assert chain_common.units(150_000_000, 8) == Decimal("1.5")
    assert chain_common.units("1e3", 0) == Decimal(1000)
    assert chain_common.amount_text(chain_common.units(10**26, 18), "ETH") == "100000000 ETH"
    assert chain_common.amount_text(Decimal("NaN"), "DOGE") is None
    assert chain_common.amount_text(float("inf"), "DOGE") is None
    assert chain_common.amount_text(Decimal("1e400"), "DOGE") is None


async def test_a_balance_that_is_not_a_number_is_not_shown():
    for balance in ("NaN", "1e400", "Infinity"):
        answer = json_response({"final_balance": balance, "total_received": balance, "txs": []})
        async with make_ctx(routes({f"api.blockcypher.com/v1/doge/main/addrs/{DOGE}/full": answer})) as ctx:
            result = await chain_dogecoin.dogecoin(ent("crypto", DOGE), ctx)
        shown = str([e.to_dict() for e in result.entities])
        assert "NaN" not in shown and "Infinity" not in shown and "0000000000" not in shown


# ---------------------------------------------------------------- ENS
NAME = "daniel-hart.eth"
ETH = "0x" + "ab" * 20


async def test_ens_address_records_are_capped():
    chains = {f"c{i}": BTC_OTHERS[i % len(BTC_OTHERS)] for i in range(500)}
    chains |= {f"x{i}": f"bc1{'q' * 30}{i}" for i in range(20)}  # bech32-shaped, bad checksums
    answer = json_response({"name": NAME, "address": ETH, "chains": chains})
    async with make_ctx(routes({f"enstate.rs/n/{NAME}": answer})) as ctx:
        result = await chain_ens.ens(ent("domain", NAME), ctx)
    records = [e for e in by_type(result.entities, "crypto") if e.value != ETH]
    assert 0 < len(records) <= chain_ens.MAX_CHAIN_RECORDS == 20
    assert all(chain_common.address_problem("bitcoin", r.value) is None for r in records)
    assert "Showing 20 of the name's address records" in result.note


@pytest.mark.parametrize(
    "record", ["https://twitter.com/daniel_hart", "twitter.com/daniel_hart", "https://www.twitter.com/daniel_hart/", "https://x.com/daniel_hart", "@daniel_hart", "https://mobile.twitter.com/daniel_hart"]
)
async def test_ens_twitter_records_written_as_links_are_kept(record):
    answer = json_response({"name": NAME, "address": ETH, "records": {"com.twitter": record}})
    async with make_ctx(routes({f"enstate.rs/n/{NAME}": answer})) as ctx:
        result = await chain_ens.ens(ent("domain", NAME), ctx)
    assert [a.value for a in by_type(result.entities, "account")] == ["https://x.com/daniel_hart"]


async def test_ens_link_to_another_site_is_still_refused():
    answer = json_response({"name": NAME, "address": ETH, "records": {"com.twitter": "https://twitter.example.com/daniel_hart", "com.github": "https://gitlab.com/daniel"}})
    async with make_ctx(routes({f"enstate.rs/n/{NAME}": answer})) as ctx:
        result = await chain_ens.ens(ent("domain", NAME), ctx)
    assert by_type(result.entities, "account") == []


# ---------------------------------------------------------------- Blockstream, asked once
async def test_blockchain_lookup_shares_blockstream_requests_with_bitcoin_transactions(monkeypatch):
    calls = []
    paced = []
    rows = [esplora_row(TXID, [(BTC_OTHERS[1], 50)], [(BTC, 40)], at=1_700_000_000)]

    def handler(request):
        calls.append(request.url.path)
        if request.url.host == "blockchain.info":
            return httpx.Response(503)
        if request.url.path == f"/api/address/{BTC}":
            return json_response({"chain_stats": {"funded_txo_sum": 40, "spent_txo_sum": 0, "tx_count": 1}})
        if request.url.path == f"/api/address/{BTC}/txs":
            return json_response(rows)
        return text("800000")

    class Recording:
        def __init__(self, name):
            self.name = name

        async def wait(self):
            paced.append(self.name)

    monkeypatch.setattr(chain_common, "pacer", lambda name, interval: Recording(name))
    root = ent("crypto", BTC)
    async with make_ctx(handler) as ctx:
        lookup = await crypto.crypto(root, ctx)
        graph = await chain_bitcoin.bitcoin_txs(root, ctx)
    assert calls.count(f"/api/address/{BTC}/txs") == 1  # one request for both sources in a run
    assert paced == ["Blockstream"] * 3  # the lookup's own request too: /address, the shared /txs, the tip height
    note = next(e for e in lookup.entities if e.id == root.id)
    assert note.props["balance"] == "0.0000004 BTC" and any(t.label == "Latest transaction" for t in note.times)
    assert [t.value for t in by_type(graph.entities, "transaction")] == [TXID]


async def test_blockchain_lookup_fallback_survives_a_failed_history():
    def handler(request):
        if request.url.host == "blockchain.info":
            return httpx.Response(503)
        if request.url.path == f"/api/address/{BTC}":
            return json_response({"chain_stats": {"funded_txo_sum": 40, "spent_txo_sum": 0, "tx_count": 1}})
        return httpx.Response(500)

    async with make_ctx(handler) as ctx:
        result = await crypto.crypto(ent("crypto", BTC), ctx)
    assert result.entities[0].props["balance"] == "0.0000004 BTC"
    async with make_ctx(lambda r: httpx.Response(500)) as ctx:
        with pytest.raises(SourceError):
            await crypto.crypto(ent("crypto", BTC), ctx)


# ---------------------------------------------------------------- impossible heights
@pytest.mark.parametrize("tip", ["999999999999", "999999999990", "100000001"])
async def test_a_tip_height_no_chain_has_gives_no_confirmations(tip):
    row = esplora_row(TXID, [(BTC_OTHERS[0], 5000)], [(BTC, 5000)], height=800_000)
    async with make_ctx(blockstream([row], tip=tip)) as ctx:
        result = await chain_bitcoin.bitcoin_txs(ent("crypto", BTC), ctx)
    tx = by_type(result.entities, "transaction")[0]
    assert tx.props.get("confirmations") is None and tx.props.get("block") == "800000"


async def test_a_block_height_no_chain_has_is_left_out():
    row = esplora_row(TXID, [(BTC_OTHERS[0], 5000)], [(BTC, 5000)], height=999_999_999_990)
    async with make_ctx(blockstream([row], tip="800009")) as ctx:
        result = await chain_bitcoin.bitcoin_txs(ent("crypto", BTC), ctx)
    tx = by_type(result.entities, "transaction")[0]
    assert tx.props.get("confirmations") is None and tx.props.get("block") is None


async def test_a_real_tip_still_gives_confirmations():
    row = esplora_row(TXID, [(BTC_OTHERS[0], 5000)], [(BTC, 5000)], height=800_000)
    async with make_ctx(blockstream([row], tip="800009")) as ctx:
        result = await chain_bitcoin.bitcoin_txs(ent("crypto", BTC), ctx)
    assert by_type(result.entities, "transaction")[0].props["confirmations"] == "10"


@pytest.mark.parametrize("confirmations, shown", [(999_999_999_990, None), (-3, None), (12, "12")])
async def test_blockcypher_confirmations_must_be_possible(confirmations, shown):
    tx = {
        "hash": TXID,
        "block_height": 5_000_000,
        "confirmations": confirmations,
        "confirmed": "2026-01-02T03:04:05Z",
        "inputs": [{"addresses": [DOGE], "output_value": 100_000_000}],
        "outputs": [{"addresses": ["DQkwDpRYUyNNnsXDb7F9t3ACnRdgFhqZp2"], "value": 100_000_000}],
    }
    answer = json_response({"final_balance": 1, "txs": [tx]})
    async with make_ctx(routes({f"api.blockcypher.com/v1/doge/main/addrs/{DOGE}/full": answer})) as ctx:
        result = await chain_dogecoin.dogecoin(ent("crypto", DOGE), ctx)
    txs = by_type(result.entities, "transaction")
    assert txs and txs[0].props.get("confirmations") == shown
