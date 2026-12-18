"""Bitcoin and Ethereum address lookups: balance, transaction count, first and latest activity.

A failed lookup is reported as an error. It must never turn into a "0 balance"
result, which would read as a real (and misleading) answer.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from ..net import BadResponse, Fetched, FetchError
from ..registry import Ctx, Result, SourceError, SourceLimited, register
from ..types import Entity, TimePoint
from ._util import check_status, finding, iso_time, read_json, text_of
from .chain_bitcoin import BLOCKSTREAM as BLOCKSTREAM_API
from .chain_common import address_problem, chain_of, esplora_rows, is_chain, paced_get

ETHPLORER = "https://api.ethplorer.io"
BLOCKCHAIN_INFO = "https://blockchain.info"
BLOCKSTREAM = "https://blockstream.info/api"


@dataclass
class Wallet:
    chain: str
    unit: str
    balance: float | None = None
    received: float | None = None
    sent: float | None = None
    transactions: int | None = None
    first: str | None = None
    latest: str | None = None
    tokens: list[str] = field(default_factory=list)
    contract_created: str | None = None
    explorer: str | None = None
    source: str = ""


def _number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return float(str(value))
    except (TypeError, ValueError):
        return None


def _count(value: Any) -> int | None:
    n = _number(value)
    return int(n) if n is not None else None


# ---------------------------------------------------------------- ethereum
def _ethplorer_error(data: Any) -> None:
    err = data.get("error") if isinstance(data, dict) else None
    if not err:
        return
    message = text_of(err.get("message") if isinstance(err, dict) else err, 160) or "unknown error"
    lowered = message.lower()
    if "limit" in lowered or "too many" in lowered:
        raise SourceLimited(f"Ethplorer: {message}")
    raise SourceError(f"Ethplorer: {message}")


async def _ethplorer(ctx: Ctx, path: str, params: dict[str, Any]) -> Any:
    res = await ctx.net.get(f"{ETHPLORER}{path}", params={"apiKey": "freekey", **params}, headers={"Accept": "application/json"})
    if res.status == 429:
        raise SourceLimited("Ethplorer is rate limiting this machine; try again later")
    try:
        data = res.json() if res.body else None
    except BadResponse:
        data = None
    # Ethplorer explains most failures in an "error" object, often alongside a 4xx status
    _ethplorer_error(data)
    check_status(res, "Ethplorer")
    if not isinstance(data, (dict, list)):
        raise SourceError("Ethplorer sent an empty answer")
    return data


def parse_ethplorer(address: str, data: dict[str, Any]) -> Wallet:
    eth = data.get("ETH") if isinstance(data.get("ETH"), dict) else {}
    if "ETH" not in data or _number(eth.get("balance")) is None:
        raise SourceError("Ethplorer's answer had no balance for this address")
    tokens = []
    for tok in data.get("tokens") or []:
        info = tok.get("tokenInfo") if isinstance(tok, dict) else None
        symbol = text_of(info.get("symbol"), 16) if isinstance(info, dict) else None
        if symbol and symbol not in tokens:
            tokens.append(symbol)
    contract = data.get("contractInfo") if isinstance(data.get("contractInfo"), dict) else {}
    return Wallet(
        chain="Ethereum",
        unit="ETH",
        balance=_number(eth.get("balance")),
        received=_number(eth.get("totalIn")),
        sent=_number(eth.get("totalOut")),
        transactions=_count(data.get("countTxs")),
        tokens=tokens[:10],
        contract_created=iso_time(contract.get("timestamp")),
        explorer=f"https://etherscan.io/address/{address}",
        source="Ethplorer",
    )


async def ethereum(ctx: Ctx, address: str) -> tuple[Wallet, str | None]:
    data = await _ethplorer(ctx, f"/getAddressInfo/{address}", {})
    if not isinstance(data, dict):
        raise SourceError("Ethplorer sent an answer Vantage could not read")
    wallet = parse_ethplorer(address, data)
    note = None
    try:
        recent = await _ethplorer(ctx, f"/getAddressTransactions/{address}", {"limit": 1})
        if isinstance(recent, list) and recent and isinstance(recent[0], dict):
            wallet.latest = iso_time(recent[0].get("timestamp"))
    except (SourceError, FetchError) as exc:
        note = f"latest transaction unavailable: {exc}"
    return wallet, note


# ---------------------------------------------------------------- bitcoin
def _btc(sats: Any) -> float | None:
    n = _number(sats)
    return n / 1e8 if n is not None else None


def _blockchain_info_error(res: Fetched) -> None:
    if res.status == 429:
        raise SourceLimited("blockchain.info is rate limiting this machine; try again later")
    if not res.ok:
        detail = text_of(res.text(), 120) if res.body and not res.is_html else None
        raise SourceError(f"blockchain.info answered HTTP {res.status}" + (f": {detail}" if detail else ""))


def parse_rawaddr(address: str, data: dict[str, Any]) -> Wallet:
    if data.get("error") or "final_balance" not in data:
        raise SourceError(f"blockchain.info: {text_of(data.get('message') or data.get('error'), 120) or 'unexpected answer'}")
    txs = data.get("txs") or []
    latest = iso_time(txs[0].get("time")) if txs and isinstance(txs[0], dict) else None
    return Wallet(
        chain="Bitcoin",
        unit="BTC",
        balance=_btc(data.get("final_balance")),
        received=_btc(data.get("total_received")),
        sent=_btc(data.get("total_sent")),
        transactions=_count(data.get("n_tx")),
        latest=latest,
        explorer=f"https://www.blockchain.com/explorer/addresses/btc/{address}",
        source="blockchain.info",
    )


async def _blockchain_info(ctx: Ctx, address: str) -> Wallet:
    res = await ctx.net.get(f"{BLOCKCHAIN_INFO}/rawaddr/{address}", params={"limit": 1}, headers={"Accept": "application/json"})
    _blockchain_info_error(res)
    data = read_json(res, "blockchain.info")
    if not isinstance(data, dict):
        raise SourceError("blockchain.info sent an answer Vantage could not read")
    wallet = parse_rawaddr(address, data)
    if wallet.transactions and wallet.transactions > 1:
        wallet.first = await _first_btc_tx(ctx, address, wallet.transactions)
    elif wallet.transactions == 1:
        wallet.first = wallet.latest
    return wallet


async def _first_btc_tx(ctx: Ctx, address: str, count: int) -> str | None:
    """The oldest transaction's time; a nice-to-have, so any failure just leaves it out."""
    try:
        res = await ctx.net.get(
            f"{BLOCKCHAIN_INFO}/rawaddr/{address}",
            params={"limit": 1, "offset": count - 1},
            headers={"Accept": "application/json"},
        )
        data = res.json() if res.ok else None
    except (FetchError, BadResponse):
        return None
    txs = data.get("txs") if isinstance(data, dict) else None
    if isinstance(txs, list) and txs and isinstance(txs[0], dict):
        return iso_time(txs[0].get("time"))
    return None


def parse_blockstream(address: str, data: dict[str, Any]) -> Wallet:
    chain = data.get("chain_stats")
    if not isinstance(chain, dict):
        raise SourceError("Blockstream's answer had no chain statistics")
    funded, spent = _number(chain.get("funded_txo_sum")), _number(chain.get("spent_txo_sum"))
    return Wallet(
        chain="Bitcoin",
        unit="BTC",
        balance=(funded - spent) / 1e8 if funded is not None and spent is not None else None,
        received=funded / 1e8 if funded is not None else None,
        sent=spent / 1e8 if spent is not None else None,
        transactions=_count(chain.get("tx_count")),
        explorer=f"https://blockstream.info/address/{address}",
        source="Blockstream",
    )


async def _blockstream(ctx: Ctx, address: str) -> Wallet:
    # spaced out with the Bitcoin transactions source's requests, and its /txs answer shared
    res = await paced_get(ctx, BLOCKSTREAM_API.name, BLOCKSTREAM_API.interval, f"{BLOCKSTREAM}/address/{address}", headers={"Accept": "application/json"})
    check_status(res, "Blockstream")
    data = read_json(res, "Blockstream")
    if not isinstance(data, dict):
        raise SourceError("Blockstream sent an answer Vantage could not read")
    wallet = parse_blockstream(address, data)
    try:
        rows = await esplora_rows(ctx, BLOCKSTREAM_API, address)
    except (SourceError, FetchError):
        rows = None  # the latest date is a nice-to-have
    if isinstance(rows, list) and rows and isinstance(rows[0], dict):
        status = rows[0].get("status")
        wallet.latest = iso_time(status.get("block_time")) if isinstance(status, dict) else None
    return wallet


async def bitcoin(ctx: Ctx, address: str) -> tuple[Wallet, str | None]:
    try:
        return await _blockchain_info(ctx, address), None
    except (SourceError, FetchError) as first_error:
        try:
            wallet = await _blockstream(ctx, address)
        except (SourceError, FetchError):
            raise first_error from None
        return wallet, f"blockchain.info failed ({first_error}); used Blockstream"


# ---------------------------------------------------------------- result
def _amount(value: float | None, unit: str) -> str | None:
    if value is None:
        return None
    return f"{value:.8f}".rstrip("0").rstrip(".") + f" {unit}"


def wallet_result(entity: Entity, wallet: Wallet) -> Result:
    times = []
    if wallet.contract_created:
        times.append(TimePoint("Contract created", wallet.contract_created))
    if wallet.first:
        times.append(TimePoint("First transaction", wallet.first))
    if wallet.latest and wallet.latest != wallet.first:
        times.append(TimePoint("Latest transaction", wallet.latest))
    findings = []
    balance = _amount(wallet.balance, wallet.unit)
    if balance:
        findings.append(finding("Balance", balance, "info", wallet.source))
    if wallet.contract_created:
        findings.append(finding("Smart contract", "this address is a contract, not a personal wallet", "info", wallet.source))
    out = Result()
    out.annotate(
        entity,
        props={
            "chain": wallet.chain,
            "balance": balance,
            "received": _amount(wallet.received, wallet.unit),
            "sent": _amount(wallet.sent, wallet.unit),
            "transactions": str(wallet.transactions) if wallet.transactions is not None else None,
            "tokens": ", ".join(wallet.tokens),
        },
        findings=findings,
        times=times,
        url=wallet.explorer,
    )
    return out


@register(
    "crypto",
    "Blockchain lookup",
    {"crypto"},
    "Balance, transaction count and first/latest activity of a Bitcoin or Ethereum address",
    # the other chains have sources of their own (chain_*.py)
    when=is_chain("bitcoin", "ethereum"),
)
async def crypto(entity: Entity, ctx: Ctx) -> Result:
    address = entity.value.strip()
    chain = chain_of(address)
    if chain not in ("bitcoin", "ethereum"):
        raise SourceError("Only Bitcoin and Ethereum addresses are supported.")
    problem = address_problem(chain, address)
    if problem:
        raise SourceError(problem)
    if chain == "ethereum":
        wallet, note = await ethereum(ctx, address)
    else:
        wallet, note = await bitcoin(ctx, address.lower() if address.lower().startswith("bc1") else address)
    out = wallet_result(entity, wallet)
    out.note = note
    return out
