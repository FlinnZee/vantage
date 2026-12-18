"""Certificates: Cert Spotter's certificate transparency search for a domain, and a certificate's
own names (its SANs) looked up by serial number in crt.sh, so a certificate on the board can be
expanded into the sites it covers."""
from __future__ import annotations

import json
from typing import Any

from ..hosts import is_domain, is_registrable, within
from ..net import iter_json_array_prefix
from ..registry import Ctx, Result, SourceError, register
from ..types import Entity, TimePoint
from ._util import check_status, iso_time, text_of
from .domain import MAX_CERTIFICATES, MAX_SUBDOMAINS, CtCertificate, crtsh_certificates, link_certificates, subdomain_name
from .net_common import (
    DerError,
    certificate_entity,
    check_not_limited,
    der_from_base64,
    der_serial,
    limited,
    pacer,
    read_der_certificate,
    san_name,
    serial_value,
)

CERTSPOTTER = "https://api.certspotter.com/v1/issuances"
MAX_CERT_NAMES = 30
# seconds between requests: Cert Spotter allows few lookups without an account, and crt.sh is
# a free service that is often overloaded
PACE = 1.0


def _apex(entity: Entity) -> bool:
    value = entity.value.strip().rstrip(".")
    return is_domain(value) and is_registrable(value)


# ---------------------------------------------------------------- cert spotter
def issuance_names(row: dict[str, Any]) -> list[str]:
    names: list[str] = []
    for raw in row.get("dns_names") or []:
        name = san_name(raw) if isinstance(raw, str) else None
        if name and name not in names:
            names.append(name)
    return names


def issuance_certificate(row: dict[str, Any], names: list[str]) -> Entity | None:
    """A certificate entity for one Cert Spotter issuance, or None without a readable certificate
    (the serial, which is what ties it to crt.sh's copy, is only in the certificate itself)."""
    der = der_from_base64(row.get("cert_der"))
    if not der:
        return None
    try:
        cert = read_der_certificate(der)
    except DerError:
        return None
    issuer = row.get("issuer") if isinstance(row.get("issuer"), dict) else {}
    fingerprint = text_of(row.get("cert_sha256"), 64)
    return certificate_entity(
        serial=cert.serial,
        common_name=cert.subject_cn,
        issuer=text_of(issuer.get("friendly_name"), 120) or cert.issuer,
        names=names,
        valid_from=iso_time(row.get("not_before")) or cert.valid_from,
        valid_until=iso_time(row.get("not_after")) or cert.valid_until,
        fingerprint=fingerprint.lower() if fingerprint else None,
        log="Cert Spotter",
        method="certificate transparency log (Cert Spotter)",
    )


def certspotter_result(entity: Entity, domain: str, rows: list[dict[str, Any]], truncated: bool) -> Result:
    out = Result()
    subs: dict[str, str | None] = {}  # name -> first issued
    certs: list[tuple[str, CtCertificate]] = []
    seen: set[str] = set()
    for row in rows:
        names = issuance_names(row)
        issued = iso_time(row.get("not_before"))
        for name in names:
            sub = subdomain_name(name, domain)
            if sub and (sub not in subs or (issued and (subs[sub] is None or issued < (subs[sub] or "")))):
                subs[sub] = issued
        cert = issuance_certificate(row, names)
        if cert is not None and cert.value not in seen:
            seen.add(cert.value)
            certs.append((issued or "", CtCertificate(cert, [n for n in names if not within(n, domain)])))
    for name in sorted(subs)[:MAX_SUBDOMAINS]:
        issued = subs[name]
        out.link(
            entity,
            Entity(
                type="domain",
                value=name,
                label=name,
                confidence="confirmed",
                method="certificate transparency log (Cert Spotter)",
                times=[TimePoint("First certificate issued", issued)] if issued else [],
            ),
            "subdomain",
        )
    certs.sort(key=lambda c: c[0], reverse=True)
    notes = link_certificates(out, entity, [c for _, c in certs[:MAX_CERTIFICATES]], "named on the same certificate (Cert Spotter)")
    if len(subs) > MAX_SUBDOMAINS:
        notes.append(f"Showing {MAX_SUBDOMAINS} of {len(subs)} host names")
    if truncated:
        notes.append("Cert Spotter's answer was cut at the size limit, so some certificates are missing")
    out.note = "; ".join(notes) or None
    return out


@register(
    "certspotter",
    "Cert Spotter",
    {"domain"},
    "Current certificates for the domain and its subdomains from Cert Spotter's certificate transparency search",
    when=_apex,
    budget=5.0,
)
async def certspotter(entity: Entity, ctx: Ctx) -> Result:
    domain = entity.value.strip().lower().rstrip(".")
    check_not_limited(ctx, "Cert Spotter")
    await pacer("certspotter", PACE).wait()
    check_not_limited(ctx, "Cert Spotter")  # another lookup may have been told while this one waited
    res = await ctx.net.get(
        CERTSPOTTER,
        params={"domain": domain, "include_subdomains": "true", "expand": ["dns_names", "issuer", "cert_der"]},
        headers={"Accept": "application/json"},
        max_bytes=1024 * 1024,
    )
    if res.status == 429:
        retry = text_of(res.headers.get("retry-after"), 10)
        wait = f" (it asks to wait {retry} seconds)" if retry and retry.isdigit() else ""
        raise limited(ctx, "Cert Spotter", f"Cert Spotter limits lookups without an account; try again later{wait}")
    if res.status in (400, 404):
        return Result()
    check_status(res, "Cert Spotter")
    text = res.text()
    if res.truncated:
        rows = iter_json_array_prefix(text)
    else:
        try:
            rows = json.loads(text) if text.strip() else []
        except ValueError:
            raise SourceError("Cert Spotter sent an answer Vantage could not read") from None
    if not isinstance(rows, list):
        raise SourceError("Cert Spotter sent an answer Vantage could not read")
    return certspotter_result(entity, domain, [r for r in rows if isinstance(r, dict)], res.truncated)


# ---------------------------------------------------------------- a certificate's names
def _serial(entity: Entity) -> bool:
    return serial_value(entity.value) is not None


@register(
    "crtsh_certificate",
    "Certificate names",
    {"certificate"},
    "The sites a certificate covers (its SAN names), its issuer and validity, looked up by serial number in crt.sh",
    when=_serial,
    budget=5.0,
)
async def certificate_names(entity: Entity, ctx: Ctx) -> Result:
    serial = serial_value(entity.value)
    if serial is None:
        raise SourceError("A certificate here is its serial number in hex.")
    # crt.sh keeps the serial as DER writes it (a zero byte in front when the top bit is set);
    # the bare bytes are a second try
    candidates = [der_serial(serial)]
    if candidates[0].startswith("00") and int(serial[0], 16) >= 8:
        candidates.append(candidates[0][2:])
    rows: list[dict[str, Any]] = []
    for query in candidates:
        await pacer("crt.sh", PACE).wait()
        res = await ctx.net.get("https://crt.sh/", params={"serial": query, "output": "json"}, headers={"Accept": "application/json"})
        if res.status == 404:
            continue
        check_status(res, "crt.sh")
        try:
            data = json.loads(res.text()) if res.text().strip() else []
        except ValueError:
            raise SourceError("crt.sh did not send a certificate list for this serial number") from None
        rows = [r for r in data if isinstance(r, dict) and serial_value(r.get("serial_number")) == serial] if isinstance(data, list) else []
        if rows:
            break
    if not rows:
        return Result()
    found = crtsh_certificates(rows, "", limit=1)
    if not found:
        return Result()
    cert, names = found[0].entity, found[0].names
    out = Result()
    note = out.annotate(entity, props=cert.props, times=cert.times, url=cert.url)
    if entity.label == entity.value:
        note.label = cert.label
    for name in names[:MAX_CERT_NAMES]:
        out.link(
            entity,
            Entity(type="domain", value=name, label=name, confidence="confirmed", method="name on the certificate (crt.sh)"),
            "names",
        )
    if len(names) > MAX_CERT_NAMES:
        out.note = f"Showing {MAX_CERT_NAMES} of {len(names)} names"
    return out

