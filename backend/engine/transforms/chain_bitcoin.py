"""Bitcoin transaction graph from Blockstream's public Esplora API (keyless).

The most recent transactions in and out of an address become transaction entities, and the
wallets on the other side of each (the senders of what came in, the recipients of what went
out, change back to the address left out) become crypto entities, within the caps in
chain_common. The balance itself comes from the Blockchain lookup source (crypto.py).
"""
from __future__ import annotations

from ..registry import Ctx, Result, SourceError, register
from ..types import Entity
from .chain_common import CHAINS, Esplora, add_transactions, address_problem, esplora_history, graph_note, is_chain, lookup_form

BLOCKSTREAM = Esplora("Blockstream", "https://blockstream.info/api", "https://blockstream.info", interval=0.2)


@register(
    "bitcoin_txs",
    "Bitcoin transactions",
    {"crypto"},
    "Recent Bitcoin transactions in and out of the address, with the wallets on the other side (Blockstream)",
    when=is_chain("bitcoin"),
)
async def bitcoin_txs(entity: Entity, ctx: Ctx) -> Result:
    chain = CHAINS["bitcoin"]
    problem = address_problem("bitcoin", entity.value)
    if problem:
        raise SourceError(problem)
    address = lookup_form(entity.value)
    txs, more = await esplora_history(ctx, BLOCKSTREAM, chain, address)
    out = Result()
    if not txs:
        return out
    findings = add_transactions(out, entity, chain, txs, "Blockstream API", "Bitcoin transactions")
    if findings:
        out.annotate(entity, findings=findings)
    out.note = graph_note(txs, more)
    return out
