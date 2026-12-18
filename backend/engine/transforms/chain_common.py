"""What the blockchain sources share: which chain an address belongs to, the transaction
graph they all draw, and the bundled lists of sanctioned, scam and mixer addresses.

No source is registered here. The address checks are offline: base58check and bech32
checksums are verified with hashlib, so a typo is caught before any service is asked.
"""
from __future__ import annotations

import functools
import hashlib
import json
import re
import time
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from ..net import Fetched, FetchError, iter_json_array_prefix
from ..registry import Ctx, Result, SourceError, SourceLimited
from ..types import Edge, Entity, Finding, TimePoint
from ._util import DATA_DIR, check_status, finding, iso_time, read_json
from .net_common import once_per_run, pacer

# How much of an address's history one lookup draws, so a busy exchange wallet cannot flood
# the board: the most recent transactions, a few wallets on the other side of each, and a
# ceiling on wallets overall.
MAX_TXS = 10
MAX_PARTIES = 5
MAX_WALLETS = 20


# ---------------------------------------------------------------- chains
@dataclass(frozen=True)
class Chain:
    id: str  # what a transaction's props["chain"] holds
    name: str  # shown to people
    unit: str
    decimals: int


CHAINS: dict[str, Chain] = {
    c.id: c
    for c in (
        Chain("bitcoin", "Bitcoin", "BTC", 8),
        Chain("ethereum", "Ethereum", "ETH", 18),
        Chain("litecoin", "Litecoin", "LTC", 8),
        Chain("dogecoin", "Dogecoin", "DOGE", 8),
        Chain("tron", "TRON", "TRX", 6),
        Chain("solana", "Solana", "SOL", 9),
    )
}

B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
_B58_INDEX = {c: i for i, c in enumerate(B58_ALPHABET)}
_B58 = "[1-9A-HJ-NP-Za-km-z]"
_EVM = re.compile(r"0x[0-9a-fA-F]{40}")
_SEGWIT = re.compile(r"(bc|ltc)1[0-9a-z]{25,87}")
_SEGWIT_PREFIX = {"bc": "bitcoin", "ltc": "litecoin"}
_HEX_TXID = re.compile(r"[0-9a-fA-F]{64}")
# The shapes alone, in the order they are tried. Used when a checksum does not match, so a
# mistyped address still goes to the right chain's source and is reported there as a typo.
_SHAPES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("bitcoin", re.compile(rf"[13]{_B58}{{25,34}}")),
    ("litecoin", re.compile(rf"[LM]{_B58}{{26,33}}")),
    ("dogecoin", re.compile(rf"[DA9]{_B58}{{33}}")),
    ("tron", re.compile(rf"T{_B58}{{33}}")),
)
# base58check version bytes. 0x05 (P2SH, "3...") is shared by Bitcoin and old Litecoin
# addresses; it is read as Bitcoin, the way every explorer does.
_VERSIONS: dict[int, str] = {
    0x00: "bitcoin",
    0x05: "bitcoin",
    0x30: "litecoin",
    0x32: "litecoin",
    0x1E: "dogecoin",
    0x16: "dogecoin",
    0x41: "tron",
}


def _dsha(data: bytes) -> bytes:
    return hashlib.sha256(hashlib.sha256(data).digest()).digest()


def b58decode(text: str) -> bytes | None:
    if not text or len(text) > 128:
        return None
    n = 0
    for ch in text:
        i = _B58_INDEX.get(ch)
        if i is None:
            return None
        n = n * 58 + i
    body = n.to_bytes((n.bit_length() + 7) // 8, "big") if n else b""
    return b"\x00" * (len(text) - len(text.lstrip("1"))) + body


def b58encode(data: bytes) -> str:
    n = int.from_bytes(data, "big")
    out: list[str] = []
    while n:
        n, r = divmod(n, 58)
        out.append(B58_ALPHABET[r])
    return "1" * (len(data) - len(data.lstrip(b"\x00"))) + "".join(reversed(out))


def b58check_encode(payload: bytes) -> str:
    return b58encode(payload + _dsha(payload)[:4])


def b58check_payload(text: str) -> bytes | None:
    """The payload (version byte first) of a base58check string, or None when it is not one."""
    raw = b58decode(text)
    if raw is None or len(raw) < 5 or _dsha(raw[:-4])[:4] != raw[-4:]:
        return None
    return raw[:-4]


# bech32 / bech32m (BIP 173, BIP 350)
_BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
_BECH32M = 0x2BC830A3


def _polymod(values: list[int]) -> int:
    gen = (0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)
    chk = 1
    for v in values:
        top = chk >> 25
        chk = (chk & 0x1FFFFFF) << 5 ^ v
        for i in range(5):
            if (top >> i) & 1:
                chk ^= gen[i]
    return chk


def _hrp_expand(hrp: str) -> list[int]:
    return [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]


def _regroup(data: list[int], frombits: int, tobits: int, pad: bool) -> list[int] | None:
    acc = bits = 0
    out: list[int] = []
    maxv = (1 << tobits) - 1
    for value in data:
        acc = (acc << frombits) | value
        bits += frombits
        while bits >= tobits:
            bits -= tobits
            out.append((acc >> bits) & maxv)
    if pad:
        if bits:
            out.append((acc << (tobits - bits)) & maxv)
    elif bits >= frombits or ((acc << (tobits - bits)) & maxv):
        return None
    return out


def segwit_valid(address: str) -> bool:
    """A bech32 (witness v0) or bech32m (v1+) address with a matching checksum."""
    if address != address.lower() and address != address.upper():
        return False
    a = address.lower()
    pos = a.rfind("1")
    if pos < 1 or pos + 7 > len(a) or len(a) > 90:
        return False
    hrp, rest = a[:pos], a[pos + 1 :]
    data = [_BECH32.find(c) for c in rest]
    if -1 in data or not data:
        return False
    version = data[0]
    const = _polymod(_hrp_expand(hrp) + data)
    if version > 16 or const != (1 if version == 0 else _BECH32M):
        return False
    program = _regroup(data[1:-6], 5, 8, False)
    if program is None or not 2 <= len(program) <= 40:
        return False
    return version != 0 or len(program) in (20, 32)


def segwit_encode(hrp: str, version: int, program: bytes) -> str:
    """The bech32(m) address for a witness program (tests and fixtures build addresses with it)."""
    data = [version] + (_regroup(list(program), 8, 5, True) or [])
    const = 1 if version == 0 else _BECH32M
    poly = _polymod(_hrp_expand(hrp) + data + [0] * 6) ^ const
    checksum = [(poly >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(_BECH32[d] for d in data + checksum)


def chain_of(address: str) -> str | None:
    """"bitcoin", "ethereum", "litecoin", "dogecoin", "tron" or "solana" for an address in that
    chain's format, else None. Any EVM address reads as Ethereum."""
    v = address.strip()
    if _EVM.fullmatch(v):
        return "ethereum"
    low = v.lower()
    m = _SEGWIT.fullmatch(low)
    if m and (v == low or v == v.upper()):
        return "bitcoin" if m.group(1) == "bc" else "litecoin"
    if not 25 <= len(v) <= 44 or any(c not in _B58_INDEX for c in v):
        return None
    payload = b58check_payload(v)
    if payload is not None and len(payload) == 21:
        return _VERSIONS.get(payload[0])
    raw = b58decode(v)
    if raw is not None and len(raw) == 32:
        return "solana"
    for chain, shape in _SHAPES:
        if shape.fullmatch(v):
            return chain
    return None


def address_problem(chain: str, address: str) -> str | None:
    """Why address cannot be a chain address (a typo, usually), or None when it is fine."""
    v = address.strip()
    name = CHAINS[chain].name if chain in CHAINS else chain
    typo = f"This is not a valid {name} address: its checksum does not match. Check it for a typo."
    if chain == "ethereum":
        return None if _EVM.fullmatch(v) else f"This is not a valid {name} address."
    m = _SEGWIT.fullmatch(v.lower())
    if m:
        if _SEGWIT_PREFIX.get(m.group(1)) != chain:
            return f"This is not a {name} address."
        return None if segwit_valid(v) else typo
    if chain == "solana":
        raw = b58decode(v)
        return None if raw is not None and len(raw) == 32 else "This is not a valid Solana address."
    payload = b58check_payload(v)
    if payload is None or len(payload) != 21:
        return typo
    if _VERSIONS.get(payload[0]) != chain:
        return f"This is not a {name} address."
    return None


def party_ok(chain: str, address: Any) -> bool:
    """address is a well-formed address of chain (checksum included). Counterparties come from a
    service's answer, and only real addresses may become wallets on the board."""
    if not isinstance(address, str) or not 20 <= len(address) <= 100:
        return False
    if address_problem(chain, address) is None:
        return True
    # Litecoin's old P2SH addresses share Bitcoin's version byte ("3...")
    return chain == "litecoin" and address.startswith("3") and address_problem("bitcoin", address) is None


def txid_ok(chain: str, txid: Any) -> bool:
    """txid has the shape of a transaction id on chain: 64 hex digits, or for Solana a base58
    signature of 64 bytes. It ends up in a node's value and an explorer link."""
    if not isinstance(txid, str):
        return False
    if chain == "solana":
        raw = b58decode(txid) if len(txid) <= 90 else None
        return raw is not None and len(raw) == 64
    return bool(_HEX_TXID.fullmatch(txid))


def lookup_form(address: str) -> str:
    """The address as services want it: bech32 in lowercase, everything else as written."""
    v = address.strip()
    return v.lower() if _SEGWIT.fullmatch(v.lower()) else v


def is_chain(*chains: str):
    """A when= check for sources that take addresses of some chains only."""

    def check(entity: Entity) -> bool:
        return entity.type == "crypto" and chain_of(entity.value) in chains

    check.__name__ = "is_" + "_or_".join(chains)
    check.chains = chains  # type: ignore[attr-defined]  # read by Transform.info for the UI
    return check


def tron_hex_to_base58(value: Any) -> str | None:
    """TronGrid writes addresses inside raw transactions as hex ("41" + 20 bytes)."""
    text = str(value or "").strip()
    if text.startswith("0x"):
        text = "41" + text[2:]
    if not re.fullmatch(r"41[0-9a-fA-F]{40}", text):
        return None
    return b58check_encode(bytes.fromhex(text))


# ---------------------------------------------------------------- amounts
# More of a chain's smallest unit than any chain has (ETH's whole supply is about 1.2e26 wei):
# an answer above it is broken or hostile, not a balance.
MAX_BASE_UNITS = Decimal(10) ** 28


def units(base: Any, decimals: int) -> Decimal | None:
    """An integer amount in a chain's smallest unit (satoshi, sun, lamport) as coins; None for
    anything that is not a whole, finite, believable number of them."""
    if base is None or isinstance(base, bool):
        return None
    try:
        value = Decimal(str(base))
        if not value.is_finite() or abs(value) > MAX_BASE_UNITS or value != value.to_integral_value():
            return None
        return value.scaleb(-decimals)
    except (InvalidOperation, ValueError):
        return None


def amount_text(value: Decimal | float | None, unit: str) -> str | None:
    if value is None:
        return None
    try:
        value = Decimal(str(value)) if not isinstance(value, Decimal) else value
    except (InvalidOperation, ValueError):
        return None
    if not value.is_finite() or abs(value) > MAX_BASE_UNITS:
        return None
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    if text in ("-0", ""):
        text = "0"
    return f"{text} {unit}"


def short_id(value: str) -> str:
    return value if len(value) <= 16 else f"{value[:8]}…{value[-6:]}"


# ---------------------------------------------------------------- requests
async def paced_get(ctx: Ctx, service: str, interval: float, url: str, **kwargs: Any) -> Fetched:
    """ctx.net.get, spaced out so one service sees at most one request every interval seconds."""
    await pacer(service, interval).wait()
    return await ctx.net.get(url, **kwargs)


async def get_json(
    ctx: Ctx, service: str, interval: float, url: str, name: str, *, missing: tuple[int, ...] = (404,), **kwargs: Any
) -> Any | None:
    """JSON from url, or None when the status is one of missing. A cut-off JSON array keeps
    the records that arrived whole (a busy address's transactions can be large)."""
    headers = {"Accept": "application/json", **kwargs.pop("headers", {})}
    res = await paced_get(ctx, service, interval, url, headers=headers, **kwargs)
    if res.status in missing:
        return None
    if res.status == 429:
        raise SourceLimited(f"{name} is rate limiting this machine; try again later")
    check_status(res, name)
    if res.truncated and res.body.lstrip()[:1] == b"[":
        return iter_json_array_prefix(res.text(), limit=200)
    return read_json(res, name)


_TIPS: dict[str, tuple[float, int]] = {}
TIP_TTL = 60.0
# Far above the height of any chain read through these helpers (Dogecoin, the tallest, is near
# six million): a larger block number is a broken or planted answer, not a real block.
MAX_HEIGHT = 100_000_000


def _height(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_HEIGHT else None


async def tip_height(ctx: Ctx, service: str, interval: float, url: str) -> int | None:
    """The chain's current height (for confirmations), kept for a minute; None if unknown."""
    hit = _TIPS.get(url)
    now = time.monotonic()
    if hit and now - hit[0] < TIP_TTL:
        return hit[1]
    try:
        res = await paced_get(ctx, service, interval, url, headers={"Accept": "text/plain"})
    except FetchError:
        return None
    text = res.text().strip() if res.ok and not res.truncated else ""
    if not (text.isascii() and text.isdigit()) or len(text) > 12 or _height(int(text)) is None:
        return None
    _TIPS[url] = (now, int(text))
    return int(text)


# ---------------------------------------------------------------- the graph
@dataclass
class Tx:
    """One transaction as seen from the address that led to it."""

    txid: str
    direction: str  # "in" or "out"
    amount: Decimal | None
    unit: str
    url: str
    parties: list[str] = field(default_factory=list)  # the other side, every address, unique
    fee: Decimal | None = None
    fee_unit: str | None = None
    block: int | None = None
    confirmations: int | None = None
    at: str | None = None
    mined: bool = False  # a coinbase: new coins, nobody on the other side
    failed: bool = False
    pending: bool = False  # not in a block yet


@dataclass
class Summary:
    """An address's totals, for the chains whose source also reports the balance."""

    balance: Decimal | None = None
    received: Decimal | None = None
    sent: Decimal | None = None
    transactions: int | None = None
    first: str | None = None
    latest: str | None = None
    tokens: list[str] = field(default_factory=list)
    created: str | None = None


def unique(values: list[str], skip: str) -> list[str]:
    seen = {skip.lower() if _folds(skip) else skip}
    out: list[str] = []
    for v in values:
        key = v.lower() if _folds(v) else v
        if v and key not in seen:
            seen.add(key)
            out.append(v)
    return out


def _folds(address: str) -> bool:
    return bool(_EVM.fullmatch(address) or _SEGWIT.fullmatch(address.lower()))


def same_address(a: str, b: str) -> bool:
    return a.lower() == b.lower() if _folds(a) or _folds(b) else a == b


def tx_label(tx: Tx) -> str:
    if tx.mined:
        return f"{amount_text(tx.amount, tx.unit)} mined" if tx.amount is not None else "Newly mined coins"
    if tx.amount is None:
        return f"Transaction {short_id(tx.txid)}"
    return f"{amount_text(tx.amount, tx.unit)} {'received' if tx.direction == 'in' else 'sent'}"


def tx_entity(tx: Tx, chain: Chain, method: str) -> Entity:
    return Entity(
        type="transaction",
        value=tx.txid,
        label=tx_label(tx),
        props={
            "chain": chain.id,
            "direction": tx.direction,
            "amount": amount_text(tx.amount, tx.unit),
            "fee": amount_text(tx.fee, tx.fee_unit or chain.unit),
            "block": str(tx.block) if tx.block is not None else None,
            "confirmations": str(tx.confirmations) if tx.confirmations is not None else ("0" if tx.pending else None),
            "counterparties": str(len(tx.parties)),
            "status": "failed" if tx.failed else ("waiting to be confirmed" if tx.pending else None),
            "coinbase": "yes" if tx.mined else None,
        },
        times=[TimePoint("Transaction", tx.at)] if tx.at else [],
        url=tx.url,
        confidence="confirmed",
        method=method,
    )


def wallet_entity(address: str, chain: Chain, method: str) -> Entity:
    return Entity(
        type="crypto",
        value=address,
        label=address,
        props={"chain": chain.name},
        findings=tag_findings(address),
        confidence="confirmed",
        method=method,
    )


def add_transactions(out: Result, entity: Entity, chain: Chain, txs: list[Tx], method: str, source: str) -> list[Finding]:
    """Link the address to its most recent transactions and each of those to the wallets on the
    other side, within the caps. Returns findings for the address about tagged counterparties
    (every counterparty of the transactions read is checked, not only the ones drawn)."""
    txs = [tx for tx in txs if txid_ok(chain.id, tx.txid)]
    for tx in txs:
        tx.parties = [p for p in tx.parties if party_ok(chain.id, p)]
    flagged: dict[tuple[str, str], list[str]] = {}
    for tx in txs:
        for party in tx.parties:
            for tag in tags_for(party):
                seen = flagged.setdefault((tx.direction, tag.kind), [])
                if party not in seen:
                    seen.append(party)
    wallets: dict[str, Entity] = {}
    for tx in txs[:MAX_TXS]:
        node = out.link(entity, tx_entity(tx, chain, method), "received" if tx.direction == "in" else "sent")
        side = "from" if tx.direction == "in" else "to"
        for party in tx.parties[:MAX_PARTIES]:
            key = tag_key(party)
            wallet = wallets.get(key)
            if wallet is None:
                if len(wallets) >= MAX_WALLETS:
                    continue
                wallet = wallets[key] = wallet_entity(party, chain, method)
                out.entities.append(wallet)
            out.edges.append(Edge(node.id, wallet.id, side))
    return interaction_findings(flagged, source)


def graph_note(txs: list[Tx], more: bool) -> str | None:
    if more:
        return f"Showing the {min(len(txs), MAX_TXS)} most recent transactions; the address has more."
    return None


def summary_result(out: Result, entity: Entity, chain: Chain, summary: Summary, source: str, url: str, findings: list[Finding]) -> None:
    times = []
    if summary.created:
        times.append(TimePoint("Account created", summary.created))
    if summary.first:
        times.append(TimePoint("First transaction", summary.first))
    if summary.latest and summary.latest != summary.first:
        times.append(TimePoint("Latest transaction", summary.latest))
    balance = amount_text(summary.balance, chain.unit)
    notes = list(findings)
    if balance:
        notes.insert(0, finding("Balance", balance, "info", source))
    out.annotate(
        entity,
        props={
            "chain": chain.name,
            "balance": balance,
            "received": amount_text(summary.received, chain.unit),
            "sent": amount_text(summary.sent, chain.unit),
            "transactions": str(summary.transactions) if summary.transactions is not None else None,
            "tokens": ", ".join(summary.tokens),
        },
        findings=notes,
        times=times,
        url=url,
    )


# ---------------------------------------------------------------- esplora (Blockstream, Litecoin Space)
def rows_of(value: Any) -> list[Any]:
    """value when it is a list, else nothing: a service's answer is not trusted to have the shape
    its documentation gives."""
    return value if isinstance(value, list) else []


def object_of(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def each(parse: Any, rows: Any, *args: Any) -> list[Tx]:
    """parse(row, *args) for every row of a list that parses; a row that does not is skipped."""
    out = []
    for row in rows_of(rows):
        try:
            tx = parse(row, *args)
        except (TypeError, AttributeError, ValueError, KeyError, InvalidOperation):
            continue
        if tx is not None:
            out.append(tx)
    return out


def esplora_tx(row: Any, address: str, chain: Chain, explorer: str, tip: int | None) -> Tx | None:
    if not isinstance(row, dict) or not isinstance(row.get("txid"), str):
        return None
    vin = [v for v in rows_of(row.get("vin")) if isinstance(v, dict)]
    vout = [v for v in rows_of(row.get("vout")) if isinstance(v, dict)]
    received = spent = 0
    senders: list[str] = []
    recipients: list[str] = []
    mined = any(v.get("is_coinbase") for v in vin)
    for v in vin:
        prev = object_of(v.get("prevout"))
        who = prev.get("scriptpubkey_address")
        if not isinstance(who, str):
            continue
        if same_address(who, address):
            spent += _int(prev.get("value"))
        else:
            senders.append(who)
    for v in vout:
        who = v.get("scriptpubkey_address")
        if not isinstance(who, str):
            continue
        if same_address(who, address):
            received += _int(v.get("value"))
        else:
            recipients.append(who)
    net = received - spent
    incoming = net > 0 or (net == 0 and spent == 0)
    status = object_of(row.get("status"))
    block = _height(status.get("block_height")) if status.get("confirmed") else None
    return Tx(
        txid=row["txid"],
        direction="in" if incoming else "out",
        amount=units(abs(net), chain.decimals),
        unit=chain.unit,
        url=f"{explorer}/tx/{row['txid']}",
        parties=unique(senders if incoming else recipients, address),
        fee=units(row.get("fee"), chain.decimals) if not mined else None,
        block=block,
        confirmations=(tip - block + 1) if tip is not None and block is not None and tip >= block else None,
        at=iso_time(status.get("block_time")) if block is not None else None,
        mined=mined,
        pending=not status.get("confirmed"),
    )


def _int(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return value
    try:
        return int(str(value))
    except (TypeError, ValueError):
        return 0


def esplora_summary(data: Any, chain: Chain) -> Summary:
    stats = data.get("chain_stats") if isinstance(data, dict) else None
    if not isinstance(stats, dict) or "funded_txo_sum" not in stats:
        raise SourceError("The answer had no totals for this address")
    funded, spent = _int(stats.get("funded_txo_sum")), _int(stats.get("spent_txo_sum"))
    count = stats.get("tx_count")
    return Summary(
        balance=units(funded - spent, chain.decimals),
        received=units(funded, chain.decimals),
        sent=units(spent, chain.decimals),
        transactions=count if isinstance(count, int) and not isinstance(count, bool) else None,
    )


@dataclass(frozen=True)
class Esplora:
    name: str  # shown in messages and methods
    api: str  # base URL of the API, no trailing slash
    explorer: str  # base URL of the web explorer
    interval: float = 0.2


async def esplora_rows(ctx: Ctx, svc: Esplora, address: str) -> Any | None:
    """The service's answer for the address's recent transactions, asked once per run: the
    Bitcoin transactions source and the Blockchain lookup's fallback both read it."""

    async def fetch() -> Any | None:
        return await get_json(ctx, svc.name, svc.interval, f"{svc.api}/address/{address}/txs", svc.name, max_bytes=2 * 1024 * 1024)

    return await once_per_run(ctx, ("esplora-txs", svc.api, address), fetch)


async def esplora_history(ctx: Ctx, svc: Esplora, chain: Chain, address: str) -> tuple[list[Tx], bool]:
    """The address's recent transactions, newest first, and whether it has more than were read."""
    rows = await esplora_rows(ctx, svc, address)
    if rows is None:
        return [], False
    if not isinstance(rows, list):
        raise SourceError(f"{svc.name} sent an answer Vantage could not read")
    tip = await tip_height(ctx, svc.name, svc.interval, f"{svc.api}/blocks/tip/height")
    txs = each(esplora_tx, rows, address, chain, svc.explorer, tip)
    return txs, len(txs) > MAX_TXS


async def esplora_summary_of(ctx: Ctx, svc: Esplora, chain: Chain, address: str) -> Summary | None:
    data = await get_json(ctx, svc.name, svc.interval, f"{svc.api}/address/{address}", svc.name, missing=(400, 404))
    return esplora_summary(data, chain) if data is not None else None


# ---------------------------------------------------------------- Blockcypher (Dogecoin, Litecoin)
BLOCKCYPHER = "https://api.blockcypher.com/v1"
BLOCKCYPHER_EXPLORER = "https://live.blockcypher.com"
# keyless use is 3 requests a second and 100 an hour
BLOCKCYPHER_PACE = 0.4


def blockcypher_tx(row: Any, address: str, chain: Chain, coin: str) -> Tx | None:
    if not isinstance(row, dict) or not isinstance(row.get("hash"), str):
        return None
    received = spent = 0
    senders: list[str] = []
    recipients: list[str] = []
    inputs = [i for i in rows_of(row.get("inputs")) if isinstance(i, dict)]
    outputs = [o for o in rows_of(row.get("outputs")) if isinstance(o, dict)]
    mined = bool(inputs) and all(not i.get("addresses") and i.get("script_type") in ("empty", None) for i in inputs) and row.get("vin_sz") == 1
    for i in inputs:
        who = [a for a in rows_of(i.get("addresses")) if isinstance(a, str)]
        if any(same_address(a, address) for a in who):
            spent += _int(i.get("output_value"))
        else:
            senders.extend(who)
    for o in outputs:
        who = [a for a in rows_of(o.get("addresses")) if isinstance(a, str)]
        if any(same_address(a, address) for a in who):
            received += _int(o.get("value"))
        else:
            recipients.extend(who)
    net = received - spent
    incoming = net > 0 or (net == 0 and spent == 0)
    block = _height(row.get("block_height"))
    return Tx(
        txid=row["hash"],
        direction="in" if incoming else "out",
        amount=units(abs(net), chain.decimals),
        unit=chain.unit,
        url=f"{BLOCKCYPHER_EXPLORER}/{coin}/tx/{row['hash']}/",
        parties=unique(senders if incoming else recipients, address),
        fee=units(row.get("fees"), chain.decimals) if not mined else None,
        block=block,
        confirmations=_height(row.get("confirmations")),
        at=iso_time(row.get("confirmed")) if block is not None else None,
        mined=mined,
        pending=block is None,
    )


async def blockcypher_lookup(ctx: Ctx, coin: str, chain: Chain, address: str) -> tuple[Summary, list[Tx], bool] | None:
    """Totals and recent transactions in one request; None when Blockcypher does not know the address."""
    data = await get_json(
        ctx,
        "Blockcypher",
        BLOCKCYPHER_PACE,
        f"{BLOCKCYPHER}/{coin}/main/addrs/{address}/full",
        "Blockcypher",
        params={"limit": MAX_TXS, "txlimit": 40},
        max_bytes=2 * 1024 * 1024,
    )
    if data is None:
        return None
    if not isinstance(data, dict):
        raise SourceError("Blockcypher sent an answer Vantage could not read")
    if data.get("error"):
        raise SourceError(f"Blockcypher: {str(data['error'])[:160]}")
    if "final_balance" not in data and "balance" not in data:
        raise SourceError("Blockcypher's answer had no balance for this address")
    count = data.get("final_n_tx", data.get("n_tx"))
    summary = Summary(
        balance=units(data.get("final_balance", data.get("balance")), chain.decimals),
        received=units(data.get("total_received"), chain.decimals),
        sent=units(data.get("total_sent"), chain.decimals),
        transactions=count if isinstance(count, int) and not isinstance(count, bool) else None,
    )
    txs = each(blockcypher_tx, data.get("txs"), address, chain, coin)
    dated = [t.at for t in txs if t.at]
    if dated:
        summary.latest = max(dated)
        if summary.transactions is not None and summary.transactions <= len(txs):
            summary.first = min(dated)
    more = bool(data.get("hasMore")) or (summary.transactions is not None and summary.transactions > len(txs))
    return summary, txs, more


# ---------------------------------------------------------------- scam, mixer and sanctions lists
TAGS_PATH = DATA_DIR / "crypto_tags.json"

# what each kind of list means: the finding's label and its severity on the address itself,
# then the wording and severity for an address that dealt with one (a hop away, so one lower)
KINDS: dict[str, tuple[str, str, str, str]] = {
    "sanctioned": ("Sanctioned address", "high", "a sanctioned address", "medium"),
    "scam": ("Reported scam address", "high", "a reported scam address", "medium"),
    "mixer": ("Mixer", "medium", "a mixer", "low"),
}


@dataclass(frozen=True)
class Tag:
    kind: str  # one of KINDS
    list_id: str
    list_name: str
    text: str  # what the finding says


@dataclass
class TagIndex:
    updated: str | None
    lists: dict[str, dict[str, Any]]
    by_key: dict[str, list[Tag]]


def tag_key(address: str) -> str:
    """How an address is matched: EVM and bech32 addresses ignore case, base58 ones do not."""
    v = address.strip()
    return v.lower() if _folds(v) else v


def _tag_text(meta: dict[str, Any], note: str | None, date: str | None) -> str:
    base = str(meta.get("says") or meta.get("name") or "")
    if note:
        extra = f"{note} ({meta.get('name')}, reported {date})" if date else f"{note} ({meta.get('name')})"
        return extra[:300]
    return base[:300]


def load_tags(path: Path = TAGS_PATH) -> TagIndex:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return TagIndex(updated=None, lists={}, by_key={})
    lists = data.get("lists") if isinstance(data.get("lists"), dict) else {}
    by_key: dict[str, list[Tag]] = {}
    for list_id, meta in lists.items():
        if not isinstance(meta, dict) or meta.get("kind") not in KINDS:
            continue
        for item in meta.get("addresses") or []:
            if isinstance(item, str):
                address, note, date = item, None, None
            elif isinstance(item, list) and item and isinstance(item[0], str):
                address = item[0]
                note = str(item[1]) if len(item) > 1 and item[1] else None
                date = str(item[2]) if len(item) > 2 and item[2] else None
            else:
                continue
            tag = Tag(meta["kind"], list_id, str(meta.get("name") or list_id), _tag_text(meta, note, date))
            bucket = by_key.setdefault(tag_key(address), [])
            if tag not in bucket:
                bucket.append(tag)
    updated = data.get("updated")
    return TagIndex(updated=str(updated) if updated else None, lists=lists, by_key=by_key)


@functools.lru_cache(maxsize=1)
def bundled_tags() -> TagIndex:
    return load_tags(TAGS_PATH)


def tags_for(address: str, index: TagIndex | None = None) -> list[Tag]:
    return list((index or bundled_tags()).by_key.get(tag_key(address), []))


def tag_findings(address: str, index: TagIndex | None = None) -> list[Finding]:
    out: list[Finding] = []
    for tag in tags_for(address, index):
        label, severity = KINDS[tag.kind][0], KINDS[tag.kind][1]
        out.append(finding(label, tag.text, severity, tag.list_name))
    return out


def interaction_findings(flagged: dict[tuple[str, str], list[str]], source: str) -> list[Finding]:
    """"Sent to a mixer" and the like, for the address whose transactions were read."""
    out: list[Finding] = []
    for (direction, kind), parties in sorted(flagged.items()):
        _, _, what, severity = KINDS[kind]
        verb = "Received from" if direction == "in" else "Sent to"
        shown = ", ".join(parties[:3]) + (f" and {len(parties) - 3} more" if len(parties) > 3 else "")
        out.append(finding(f"{verb} {what}", shown, severity, source))
    return out
