"""Solana addresses: SOL balance and the recent transaction graph from the public Solana RPC
(api.mainnet-beta.solana.com, keyless: 100 requests per 10 seconds, 40 per method).

The RPC only takes POST requests, and the engine's guarded client (engine/net.py) sends GET
requests only for now. So this source is registered only when that client can send POST
(Net.post, with the same guards as Net.get); until then Vantage does not offer it.

Each lookup is two requests plus one per transaction read (MAX_SOLANA_TXS). A transaction's
direction and amount come from the address's own balance change in it: SOL, or USDC and USDT
held by the address (other tokens are left out; worthless look-alike tokens are sent to plant
fake counterparties). The wallets on the other side are the accounts whose balance moved the
other way.
"""
from __future__ import annotations

from typing import Any

from ..net import Net
from ..registry import Ctx, Result, SourceError, SourceLimited, SourceSkipped, register
from ..types import Entity
from ._util import check_status, iso_time, read_json, text_of
from .chain_common import (
    CHAINS,
    Summary,
    Tx,
    add_transactions,
    address_problem,
    each,
    graph_note,
    is_chain,
    object_of,
    rows_of,
    summary_result,
    units,
)
from .net_common import pacer

SOLANA_RPC = "https://api.mainnet-beta.solana.com"
EXPLORER = "https://explorer.solana.com"
PACE = 0.25
MAX_SOLANA_TXS = 5
# mint -> (symbol, decimals) for the tokens whose transfers are drawn
TOKENS: dict[str, tuple[str, int]] = {
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": ("USDC", 6),
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB": ("USDT", 6),
}


def can_post(net: Any) -> bool:
    return callable(getattr(net, "post", None))


async def rpc(ctx: Ctx, method: str, params: list[Any]) -> Any:
    if not can_post(ctx.net):
        raise SourceSkipped("Solana lookups need an engine that can send POST requests.")
    await pacer("Solana RPC", PACE).wait()
    res = await ctx.net.post(  # type: ignore[attr-defined]
        SOLANA_RPC,
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
        headers={"Accept": "application/json", "Content-Type": "application/json"},
    )
    if res.status == 429:
        raise SourceLimited("The Solana RPC is rate limiting this machine; try again later")
    check_status(res, "The Solana RPC")
    data = read_json(res, "The Solana RPC")
    if not isinstance(data, dict):
        raise SourceError("The Solana RPC sent an answer Vantage could not read")
    err = data.get("error")
    if err:
        message = text_of(err.get("message") if isinstance(err, dict) else err, 160) or "unknown error"
        if isinstance(err, dict) and err.get("code") == 429:
            raise SourceLimited(f"The Solana RPC is rate limiting this machine ({message})")
        raise SourceError(f"The Solana RPC: {message}")
    return data.get("result")


def _ints(values: Any) -> list[int]:
    return [v if isinstance(v, int) and not isinstance(v, bool) else 0 for v in values] if isinstance(values, list) else []


def _token_deltas(meta: dict[str, Any]) -> dict[tuple[str, str], int]:
    """(owner, mint) -> change in the token's smallest unit, for the tokens in TOKENS."""
    out: dict[tuple[str, str], int] = {}
    for sign, key in ((-1, "preTokenBalances"), (1, "postTokenBalances")):
        for row in rows_of(meta.get(key)):
            if not isinstance(row, dict) or row.get("mint") not in TOKENS or not isinstance(row.get("owner"), str):
                continue
            amount = object_of(row.get("uiTokenAmount")).get("amount")
            try:
                value = int(str(amount))
            except (TypeError, ValueError):
                continue
            k = (row["owner"], row["mint"])
            out[k] = out.get(k, 0) + sign * value
    return out


def solana_tx(sig: dict[str, Any], tx: Any, address: str) -> Tx:
    signature = str(sig["signature"])
    base = Tx(
        txid=signature,
        direction="out",
        amount=None,
        unit="SOL",
        url=f"{EXPLORER}/tx/{signature}",
        block=sig.get("slot") if isinstance(sig.get("slot"), int) else None,
        at=iso_time(sig.get("blockTime")),
        failed=sig.get("err") is not None,
    )
    if not isinstance(tx, dict):
        return base
    meta = object_of(tx.get("meta"))
    message = object_of(object_of(tx.get("transaction")).get("message"))
    keys = [k.get("pubkey") if isinstance(k, dict) else k for k in rows_of(message.get("accountKeys"))]
    pre, post = _ints(meta.get("preBalances")), _ints(meta.get("postBalances"))
    deltas = {str(k): post[i] - pre[i] for i, k in enumerate(keys) if isinstance(k, str) and i < len(pre) and i < len(post)}
    fee = meta.get("fee") if isinstance(meta.get("fee"), int) else 0
    base.fee, base.fee_unit = units(fee, 9), "SOL"
    base.failed = base.failed or meta.get("err") is not None
    tokens = _token_deltas(meta)
    mine = {mint: d for (owner, mint), d in tokens.items() if owner == address and d}
    if mine:
        mint, delta = max(mine.items(), key=lambda kv: abs(kv[1]))
        symbol, decimals = TOKENS[mint]
        incoming = delta > 0
        base.direction, base.amount, base.unit = ("in" if incoming else "out"), units(abs(delta), decimals), symbol
        base.parties = [o for (o, m), d in tokens.items() if m == mint and o != address and (d < 0 if incoming else d > 0)]
        return base
    delta = deltas.get(address, 0)
    if keys and keys[0] == address:
        delta += fee  # the fee is not part of what was sent
    if delta:
        incoming = delta > 0
        base.direction, base.amount = ("in" if incoming else "out"), units(abs(delta), 9)
        base.parties = [k for k, d in deltas.items() if k != address and (d < 0 if incoming else d > 0)]
    return base


async def solana(entity: Entity, ctx: Ctx) -> Result:
    chain = CHAINS["solana"]
    problem = address_problem("solana", entity.value)
    if problem:
        raise SourceError(problem)
    address = entity.value.strip()
    balance = await rpc(ctx, "getBalance", [address])
    lamports = balance.get("value") if isinstance(balance, dict) else None
    sigs = await rpc(ctx, "getSignaturesForAddress", [address, {"limit": MAX_SOLANA_TXS + 1}])
    rows = [s for s in sigs or [] if isinstance(s, dict) and isinstance(s.get("signature"), str)] if isinstance(sigs, list) else []
    if lamports in (None, 0) and not rows:
        return Result()
    txs: list[Tx] = []
    unread = 0
    for row in rows[:MAX_SOLANA_TXS]:
        try:
            detail = await rpc(ctx, "getTransaction", [row["signature"], {"encoding": "jsonParsed", "maxSupportedTransactionVersion": 0}])
        except SourceError as e:
            # one transaction in a newer format (or one the node no longer keeps) must not sink the rest
            if "transaction version" not in str(e).lower() and "not available" not in str(e).lower():
                raise
            unread += 1
            continue
        txs += each(solana_tx, [row], detail, address)
    summary = Summary(balance=units(lamports, chain.decimals) if isinstance(lamports, int) else None)
    dated = [t.at for t in txs if t.at]
    summary.latest = max(dated) if dated else None
    if len(rows) <= MAX_SOLANA_TXS and dated:
        summary.first = min(dated)
        summary.transactions = len(rows)
    out = Result()
    flagged = add_transactions(out, entity, chain, txs, "Solana RPC", "Solana lookup")
    summary_result(out, entity, chain, summary, "Solana RPC", f"{EXPLORER}/address/{address}", flagged)
    out.note = graph_note(txs, len(rows) > MAX_SOLANA_TXS) if txs else None
    if unread:
        skipped = f"left out {unread} transaction{'s' if unread != 1 else ''} the RPC would not return in a format Vantage reads"
        out.note = f"{out.note}; {skipped}" if out.note else skipped[0].upper() + skipped[1:]
    return out


if can_post(Net):
    register(
        "solana",
        "Solana lookup",
        {"crypto"},
        "Balance and recent transactions of a Solana address, with the wallets on the other side (Solana RPC)",
        when=is_chain("solana"),
    )(solana)
