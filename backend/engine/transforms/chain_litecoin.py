"""Litecoin addresses: balance, activity and the recent transaction graph (keyless).

Litecoin Space (the Litecoin Foundation's Esplora API) answers first; when it fails,
Blockcypher's keyless API is asked instead and the note says so.
"""
from __future__ import annotations

from ..net import FetchError
from ..registry import Ctx, Result, SourceError, register
from ..types import Entity
from .chain_common import (
    CHAINS,
    Esplora,
    Summary,
    Tx,
    add_transactions,
    address_problem,
    blockcypher_lookup,
    esplora_history,
    esplora_summary_of,
    graph_note,
    is_chain,
    lookup_form,
    summary_result,
)

LITECOIN_SPACE = Esplora("Litecoin Space", "https://litecoinspace.org/api", "https://litecoinspace.org", interval=0.2)


async def _litecoin_space(ctx: Ctx, address: str) -> tuple[Summary, list[Tx], bool, str] | None:
    chain = CHAINS["litecoin"]
    summary = await esplora_summary_of(ctx, LITECOIN_SPACE, chain, address)
    if summary is None:
        return None
    txs, more = ([], False) if not summary.transactions else await esplora_history(ctx, LITECOIN_SPACE, chain, address)
    dated = [t.at for t in txs if t.at]
    if dated:
        summary.latest = max(dated)
        confirmed = [t for t in txs if t.block is not None]
        if summary.transactions is not None and summary.transactions <= len(confirmed):
            summary.first = min(dated)
    return summary, txs, more, f"{LITECOIN_SPACE.explorer}/address/{address}"


@register(
    "litecoin",
    "Litecoin lookup",
    {"crypto"},
    "Balance, activity and recent transactions of a Litecoin address, with the wallets on the other side",
    when=is_chain("litecoin"),
)
async def litecoin(entity: Entity, ctx: Ctx) -> Result:
    chain = CHAINS["litecoin"]
    problem = address_problem("litecoin", entity.value)
    if problem:
        raise SourceError(problem)
    address = lookup_form(entity.value)
    note = None
    try:
        found = await _litecoin_space(ctx, address)
        method, source = "Litecoin Space API", "Litecoin Space"
    except (SourceError, FetchError) as first_error:
        try:
            fallback = await blockcypher_lookup(ctx, "ltc", chain, address)
        except (SourceError, FetchError):
            raise first_error from None
        found = (*fallback, f"https://live.blockcypher.com/ltc/address/{address}/") if fallback else None
        method, source = "Blockcypher API", "Blockcypher"
        note = f"Litecoin Space failed ({first_error}); used Blockcypher"
    if found is None:
        return Result(note=note)
    summary, txs, more, explorer = found
    out = Result()
    flagged = add_transactions(out, entity, chain, txs, method, "Litecoin lookup")
    summary_result(out, entity, chain, summary, source, explorer, flagged)
    out.note = "; ".join(n for n in (note, graph_note(txs, more)) if n) or None
    return out
