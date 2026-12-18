"""TRON addresses from TronGrid's public API (keyless, throttled without a key).

Three requests: the account (TRX balance, creation and latest activity, token balances),
its recent TRX transfers and its recent USDT and USDC transfers. Only those two tokens are
drawn: TRON addresses receive many worthless look-alike tokens sent to plant fake
counterparties ("address poisoning"), and zero-value transfers are left out for the same
reason.
"""
from __future__ import annotations

from typing import Any

from ..net import BadResponse
from ..registry import Ctx, Result, SourceError, SourceLimited, register
from ..types import Entity
from ._util import check_status, iso_time, text_of
from .chain_common import (
    CHAINS,
    MAX_TXS,
    Summary,
    Tx,
    add_transactions,
    address_problem,
    amount_text,
    each,
    graph_note,
    is_chain,
    object_of,
    paced_get,
    rows_of,
    summary_result,
    tron_hex_to_base58,
    units,
)

TRONGRID = "https://api.trongrid.io"
EXPLORER = "https://tronscan.org/#"
PACE = 0.35
# contract address -> (symbol, decimals) for the tokens whose transfers are drawn
TOKENS: dict[str, tuple[str, int]] = {
    "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t": ("USDT", 6),
    "TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8": ("USDC", 6),
}
_THROTTLED = ("rate", "limit", "frequency", "suspended")


async def _grid(ctx: Ctx, path: str, params: dict[str, Any] | None = None) -> Any:
    res = await paced_get(ctx, "TronGrid", PACE, f"{TRONGRID}{path}", params=params, headers={"Accept": "application/json"})
    try:
        data = res.json()
    except BadResponse:
        data = None
    message = None
    if isinstance(data, dict) and (data.get("success") is False or data.get("Error") or data.get("error")):
        message = text_of(data.get("error") or data.get("Error") or "the request failed", 160)
    # without a key TronGrid throttles hard, and says so with 403 or 429 and a sentence
    if res.status == 429 or (message and any(w in message.lower() for w in _THROTTLED)):
        raise SourceLimited("TronGrid is rate limiting this machine; try again later")
    if message:
        raise SourceError(f"TronGrid: {message}")
    check_status(res, "TronGrid")
    if not isinstance(data, dict):
        raise SourceError("TronGrid sent an answer Vantage could not read")
    return data


def parse_account(data: dict[str, Any]) -> Summary | None:
    rows = data.get("data")
    if not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
        return None
    acct = rows[0]
    tokens: list[str] = []
    for entry in rows_of(acct.get("trc20")):
        if not isinstance(entry, dict):
            continue
        for contract, raw in entry.items():
            known = TOKENS.get(contract)
            value = units(raw, known[1]) if known else None
            if known and value:
                tokens.append(amount_text(value, known[0]) or "")
    return Summary(
        balance=units(acct.get("balance", 0), CHAINS["tron"].decimals),
        created=iso_time(acct.get("create_time"), "ms"),
        latest=iso_time(acct.get("latest_opration_time") or acct.get("latest_operation_time"), "ms"),
        tokens=[t for t in tokens if t],
    )


def trx_transfer(row: Any, address: str) -> Tx | None:
    """A plain TRX transfer (TransferContract); other contract calls are left out."""
    if not isinstance(row, dict) or not isinstance(row.get("txID"), str):
        return None
    raw = object_of(row.get("raw_data"))
    contracts = rows_of(raw.get("contract"))
    if not contracts or not isinstance(contracts[0], dict) or contracts[0].get("type") != "TransferContract":
        return None
    value = object_of(object_of(contracts[0].get("parameter")).get("value"))
    sender, receiver = tron_hex_to_base58(value.get("owner_address")), tron_hex_to_base58(value.get("to_address"))
    amount = units(value.get("amount"), CHAINS["tron"].decimals)
    if not sender or not receiver or not amount:
        return None
    incoming = receiver == address
    if not incoming and sender != address:
        return None
    ret = rows_of(row.get("ret"))
    result = ret[0].get("contractRet") if ret and isinstance(ret[0], dict) else None
    fee = ret[0].get("fee") if ret and isinstance(ret[0], dict) else None
    block = row.get("blockNumber")
    return Tx(
        txid=row["txID"],
        direction="in" if incoming else "out",
        amount=amount,
        unit="TRX",
        url=f"{EXPLORER}/transaction/{row['txID']}",
        parties=[sender if incoming else receiver] if sender != receiver else [],
        fee=units(fee, 6) if fee else None,
        fee_unit="TRX",
        block=block if isinstance(block, int) and not isinstance(block, bool) else None,
        at=iso_time(row.get("block_timestamp"), "ms"),
        failed=result not in (None, "SUCCESS"),
    )


def token_transfer(row: Any, address: str) -> Tx | None:
    if not isinstance(row, dict) or not isinstance(row.get("transaction_id"), str):
        return None
    info = object_of(row.get("token_info"))
    known = TOKENS.get(str(info.get("address") or ""))
    if not known or row.get("type") not in (None, "Transfer"):
        return None
    amount = units(row.get("value"), known[1])
    sender, receiver = row.get("from"), row.get("to")
    if not amount or not isinstance(sender, str) or not isinstance(receiver, str):
        return None
    incoming = receiver == address
    if not incoming and sender != address:
        return None
    return Tx(
        txid=row["transaction_id"],
        direction="in" if incoming else "out",
        amount=amount,
        unit=known[0],
        url=f"{EXPLORER}/transaction/{row['transaction_id']}",
        parties=[sender if incoming else receiver] if sender != receiver else [],
        fee_unit="TRX",
        at=iso_time(row.get("block_timestamp"), "ms"),
    )


@register(
    "tron",
    "TRON lookup",
    {"crypto"},
    "Balance, activity and recent TRX, USDT and USDC transfers of a TRON address, with the wallets on the other side (TronGrid)",
    when=is_chain("tron"),
)
async def tron(entity: Entity, ctx: Ctx) -> Result:
    chain = CHAINS["tron"]
    problem = address_problem("tron", entity.value)
    if problem:
        raise SourceError(problem)
    address = entity.value.strip()
    try:
        summary = parse_account(await _grid(ctx, f"/v1/accounts/{address}"))
    except (TypeError, AttributeError, ValueError):
        raise SourceError("TronGrid sent an answer Vantage could not read") from None
    if summary is None:
        return Result(note="This TRON address has never been used, so the network does not know it yet.")
    query = {"limit": 20, "only_confirmed": "true"}
    plain = await _grid(ctx, f"/v1/accounts/{address}/transactions", query)
    tokens = await _grid(ctx, f"/v1/accounts/{address}/transactions/trc20", query)
    plain_rows, token_rows = rows_of(plain.get("data")), rows_of(tokens.get("data"))
    txs = each(trx_transfer, plain_rows, address) + each(token_transfer, token_rows, address)
    txs.sort(key=lambda t: t.at or "", reverse=True)
    out = Result()
    flagged = add_transactions(out, entity, chain, txs, "TronGrid API", "TRON lookup")
    summary_result(out, entity, chain, summary, "TronGrid", f"{EXPLORER}/address/{address}", flagged)
    more = len(txs) > MAX_TXS or len(plain_rows) >= 20 or len(token_rows) >= 20
    out.note = graph_note(txs, more) if txs else None
    return out
