"""Dogecoin addresses: balance, activity and the recent transaction graph from Blockcypher.

Blockcypher's keyless API allows 3 requests a second and 100 an hour; one lookup is one
request (totals and the latest transactions with their inputs and outputs come together).
"""
from __future__ import annotations

from ..registry import Ctx, Result, SourceError, register
from ..types import Entity
from .chain_common import CHAINS, add_transactions, address_problem, blockcypher_lookup, graph_note, is_chain, summary_result


@register(
    "dogecoin",
    "Dogecoin lookup",
    {"crypto"},
    "Balance, activity and recent transactions of a Dogecoin address, with the wallets on the other side (Blockcypher)",
    when=is_chain("dogecoin"),
)
async def dogecoin(entity: Entity, ctx: Ctx) -> Result:
    chain = CHAINS["dogecoin"]
    problem = address_problem("dogecoin", entity.value)
    if problem:
        raise SourceError(problem)
    address = entity.value.strip()
    found = await blockcypher_lookup(ctx, "doge", chain, address)
    if found is None:
        return Result()
    summary, txs, more = found
    out = Result()
    flagged = add_transactions(out, entity, chain, txs, "Blockcypher API", "Dogecoin lookup")
    summary_result(out, entity, chain, summary, "Blockcypher", f"https://live.blockcypher.com/doge/address/{address}/", flagged)
    out.note = graph_note(txs, more)
    return out
