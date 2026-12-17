"""Real OSINT transforms. Every source here is free and keyless."""
from __future__ import annotations

import asyncio
import hashlib
import json
from pathlib import Path

from .registry import register
from .types import Context, Edge, Entity, Finding, TransformResult

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)

_SITES = json.loads((Path(__file__).parent / "data" / "sites.json").read_text(encoding="utf-8"))


# ---------------------------------------------------------------- username
async def _check_site(http, site: dict, username: str, sem: asyncio.Semaphore):
    url = site["url"].format(u=username)
    try:
        async with sem:
            r = await http.get(url, headers={"User-Agent": UA}, timeout=8.0)
    except Exception:
        return None  # network error / timeout -> unknown
    if r.status_code in (404, 410):
        return False
    if r.status_code in (403, 429, 500, 503):
        return None
    body = r.text
    if "present_text" in site:
        return r.status_code == 200 and site["present_text"] in body
    if "absent_text" in site:
        return r.status_code == 200 and site["absent_text"] not in body
    return r.status_code == 200


@register("sherlock", "Username footprint", {"username", "person", "account"})
async def username_accounts(inp: Entity, ctx: Context) -> TransformResult:
    username = inp.value.split("/")[-1].strip().lstrip("@")
    if not username:
        return TransformResult()
    sem = asyncio.Semaphore(24)
    results = await asyncio.gather(
        *[_check_site(ctx.http, s, username, sem) for s in _SITES]
    )
    out = TransformResult()
    for site, found in zip(_SITES, results):
        if found is True:
            e = Entity(
                type="account",
                label=site["name"],
                value=site["url"].format(u=username),
                source="Username footprint",
                props={"platform": site["name"], "category": site.get("cat", "")},
            )
            out.entities.append(e)
            out.edges.append(Edge(source=inp.id, target=e.id, label="account"))
    return out


# ---------------------------------------------------------------- email
@register("email_recon", "Email intelligence", {"email"})
async def email_recon(inp: Entity, ctx: Context) -> TransformResult:
    email = inp.value.strip().lower()
    out = TransformResult()
    if "@" not in email:
        return out
    local, domain = email.split("@", 1)

    # Gravatar existence (md5 of email, d=404)
    h = hashlib.md5(email.encode()).hexdigest()
    try:
        r = await ctx.http.get(
            f"https://www.gravatar.com/avatar/{h}?d=404",
            headers={"User-Agent": UA}, timeout=8.0,
        )
        if r.status_code == 200:
            g = Entity(
                type="account", label="Gravatar",
                value=f"https://gravatar.com/{h}", source="Gravatar",
                props={"md5": h, "registered": "true"},
            )
            out.entities.append(g)
            out.edges.append(Edge(source=inp.id, target=g.id, label="gravatar"))
    except Exception:
        pass

    # MX record -> is the domain able to receive mail
    mx = await _resolve(domain, "MX")
    if mx:
        provider = _mail_provider(mx)
        o = Entity(
            type="org", label=provider, value=mx[0],
            source="DNS MX", props={"mx": ", ".join(mx[:3]), "domain": domain},
            findings=[Finding("Mailbox domain", f"MX present ({provider})", "low", "DNS")],
        )
        out.entities.append(o)
        out.edges.append(Edge(source=inp.id, target=o.id, label="mail host"))

    # derive a username entity for pivoting
    u = Entity(
        type="username", label=local, value=local, source="derived",
        props={"from": email},
    )
    out.entities.append(u)
    out.edges.append(Edge(source=inp.id, target=u.id, label="handle"))
    return out


def _mail_provider(mx: list[str]) -> str:
    j = " ".join(mx).lower()
    for key, name in [
        ("google", "Google Workspace"), ("outlook", "Microsoft 365"),
        ("microsoft", "Microsoft 365"), ("zoho", "Zoho Mail"),
        ("protonmail", "Proton Mail"), ("proton", "Proton Mail"),
        ("icloud", "iCloud Mail"), ("yahoodns", "Yahoo"),
        ("secureserver", "GoDaddy"), ("pphosted", "Proofpoint"),
    ]:
        if key in j:
            return name
    return "Mail host"


# ---------------------------------------------------------------- ip
@register("ip_geo", "IP intelligence", {"ip"})
async def ip_geo(inp: Entity, ctx: Context) -> TransformResult:
    out = TransformResult()
    fields = "status,country,regionName,city,lat,lon,isp,org,as,proxy,hosting,mobile,query"
    try:
        r = await ctx.http.get(
            f"http://ip-api.com/json/{inp.value}?fields={fields}",
            headers={"User-Agent": UA}, timeout=8.0,
        )
        d = r.json()
    except Exception:
        return out
    if d.get("status") != "success":
        return out

    if d.get("lat") is not None:
        loc = Entity(
            type="location",
            label=f"{d.get('city','?')}, {d.get('country','?')}",
            value=f"{d['lat']},{d['lon']}",
            source="ip-api",
            props={"region": d.get("regionName", ""), "city": d.get("city", "")},
        )
        out.entities.append(loc)
        out.edges.append(Edge(source=inp.id, target=loc.id, label="geolocated"))

    org = Entity(
        type="org", label=d.get("isp") or d.get("org") or "Network",
        value=d.get("as", ""), source="ip-api",
        props={"isp": d.get("isp", ""), "as": d.get("as", ""), "org": d.get("org", "")},
    )
    flags = []
    if d.get("proxy"):
        flags.append(Finding("Proxy / VPN", "flagged as anonymizer", "high", "ip-api"))
    if d.get("hosting"):
        flags.append(Finding("Hosting / datacenter", "server IP, not residential", "medium", "ip-api"))
    if d.get("mobile"):
        flags.append(Finding("Mobile network", "cellular carrier", "low", "ip-api"))
    org.findings = flags
    out.entities.append(org)
    out.edges.append(Edge(source=inp.id, target=org.id, label="owned by"))
    return out


# ---------------------------------------------------------------- domain
@register("domain_dns", "Domain / DNS", {"domain"})
async def domain_dns(inp: Entity, ctx: Context) -> TransformResult:
    domain = inp.value.strip().lower()
    out = TransformResult()

    a = await _resolve(domain, "A")
    for ip in a[:4]:
        e = Entity(type="ip", label=ip, value=ip, source="DNS A", props={"record": "A"})
        out.entities.append(e)
        out.edges.append(Edge(source=inp.id, target=e.id, label="resolves to"))

    mx = await _resolve(domain, "MX")
    if mx:
        o = Entity(type="org", label=_mail_provider(mx), value=mx[0],
                   source="DNS MX", props={"mx": ", ".join(mx[:3])})
        out.entities.append(o)
        out.edges.append(Edge(source=inp.id, target=o.id, label="mail host"))

    # crt.sh certificate transparency -> subdomains
    try:
        r = await ctx.http.get(
            f"https://crt.sh/?q=%25.{domain}&output=json",
            headers={"User-Agent": UA}, timeout=12.0,
        )
        seen: set[str] = set()
        for row in r.json():
            for name in str(row.get("name_value", "")).split("\n"):
                name = name.strip().lstrip("*.").lower()
                if name.endswith(domain) and name != domain and name not in seen:
                    seen.add(name)
        for sub in sorted(seen)[:15]:
            e = Entity(type="domain", label=sub, value=sub, source="crt.sh",
                       props={"via": "certificate transparency"})
            out.entities.append(e)
            out.edges.append(Edge(source=inp.id, target=e.id, label="subdomain"))
    except Exception:
        pass
    return out


# ---------------------------------------------------------------- phone
@register("phone_info", "Phone intelligence", {"phone"})
async def phone_info(inp: Entity, ctx: Context) -> TransformResult:
    out = TransformResult()
    try:
        import phonenumbers
        from phonenumbers import carrier, geocoder, number_type, PhoneNumberType
    except Exception:
        return out
    raw = inp.value.strip()
    try:
        num = phonenumbers.parse(raw, None if raw.startswith("+") else "US")
    except Exception:
        return out

    valid = phonenumbers.is_valid_number(num)
    region = geocoder.description_for_number(num, "en") or "Unknown"
    car = carrier.name_for_number(num, "en") or "Unknown"
    ntype = number_type(num)
    line = {
        PhoneNumberType.MOBILE: "mobile",
        PhoneNumberType.FIXED_LINE: "fixed line",
        PhoneNumberType.FIXED_LINE_OR_MOBILE: "fixed/mobile",
        PhoneNumberType.VOIP: "VoIP",
        PhoneNumberType.TOLL_FREE: "toll-free",
    }.get(ntype, "unknown")

    loc = Entity(type="location", label=region, value=region, source="PhoneInfoga",
                 props={"region": region, "country_code": f"+{num.country_code}"})
    loc.findings = [Finding("Number validity", "valid" if valid else "invalid",
                            "low" if valid else "medium", "libphonenumber")]
    out.entities.append(loc)
    out.edges.append(Edge(source=inp.id, target=loc.id, label="registered in"))

    if car and car != "Unknown":
        o = Entity(type="org", label=car, value=car, source="PhoneInfoga",
                   props={"carrier": car, "line_type": line})
        out.entities.append(o)
        out.edges.append(Edge(source=inp.id, target=o.id, label="carrier"))
    return out


# ---------------------------------------------------------------- shodan internetdb
@register("ip_shodan", "Shodan InternetDB", {"ip"})
async def ip_shodan(inp: Entity, ctx: Context) -> TransformResult:
    out = TransformResult()
    try:
        r = await ctx.http.get(
            f"https://internetdb.shodan.io/{inp.value}",
            headers={"User-Agent": UA}, timeout=10.0,
        )
        if r.status_code != 200:
            return out
        d = r.json()
    except Exception:
        return out
    ports = d.get("ports", []) or []
    vulns = d.get("vulns", []) or []
    hostnames = d.get("hostnames", []) or []
    tags = d.get("tags", []) or []
    cpes = d.get("cpes", []) or []
    if ports or vulns:
        findings = []
        if ports:
            findings.append(Finding("Open ports", ", ".join(str(p) for p in ports[:20]), "medium", "Shodan"))
        for v in vulns[:12]:
            findings.append(Finding("Vulnerability", str(v), "critical", "Shodan"))
        if tags:
            findings.append(Finding("Tags", ", ".join(map(str, tags)), "low", "Shodan"))
        e = Entity(
            type="org", label=f"Exposed services ({len(ports)} ports)", value=inp.value,
            source="Shodan InternetDB",
            props={"ports": str(len(ports)), "vulns": str(len(vulns)), "cpes": ", ".join(map(str, cpes[:5]))},
            findings=findings,
        )
        out.entities.append(e)
        out.edges.append(Edge(source=inp.id, target=e.id, label="exposure"))
    for h in hostnames[:6]:
        e = Entity(type="domain", label=str(h), value=str(h), source="Shodan", props={"via": "reverse hostname"})
        out.entities.append(e)
        out.edges.append(Edge(source=inp.id, target=e.id, label="hostname"))
    return out


# ---------------------------------------------------------------- rdap registry
@register("rdap", "RDAP registry", {"ip", "domain"})
async def rdap_lookup(inp: Entity, ctx: Context) -> TransformResult:
    out = TransformResult()
    kind = "ip" if inp.type == "ip" else "domain"
    try:
        r = await ctx.http.get(
            f"https://rdap.org/{kind}/{inp.value}",
            headers={"User-Agent": UA, "Accept": "application/rdap+json"}, timeout=10.0,
        )
        if r.status_code != 200:
            return out
        d = r.json()
    except Exception:
        return out

    events = {ev.get("eventAction"): ev.get("eventDate") for ev in d.get("events", []) if isinstance(ev, dict)}
    findings = []
    if events.get("registration"):
        findings.append(Finding("Registered", str(events["registration"])[:10], "low", "RDAP"))
    if events.get("expiration"):
        findings.append(Finding("Expires", str(events["expiration"])[:10], "low", "RDAP"))

    reg = None
    for ent in d.get("entities", []):
        roles = ent.get("roles", []) or []
        if {"registrar", "registrant", "administrative"} & set(roles):
            reg = _vcard_fn(ent.get("vcardArray")) or ent.get("handle")
            break

    props: dict[str, str] = {}
    if kind == "ip":
        props["handle"] = str(d.get("handle", ""))
        props["country"] = str(d.get("country", ""))
        props["range"] = f"{d.get('startAddress','')} – {d.get('endAddress','')}".strip(" –")
    else:
        props["status"] = ", ".join(map(str, (d.get("status", []) or [])[:4]))
    label = reg or d.get("name") or d.get("handle") or "Registry record"
    e = Entity(
        type="org", label=str(label), value=str(d.get("handle", inp.value)),
        source="RDAP", props={k: v for k, v in props.items() if v}, findings=findings,
    )
    out.entities.append(e)
    out.edges.append(Edge(source=inp.id, target=e.id, label="registered"))
    return out


def _vcard_fn(vcard):
    try:
        for item in vcard[1]:
            if item[0] == "fn":
                return item[3]
    except Exception:
        return None
    return None


# ---------------------------------------------------------------- reverse dns
@register("ip_ptr", "Reverse DNS", {"ip"})
async def ip_ptr(inp: Entity, ctx: Context) -> TransformResult:
    out = TransformResult()

    def _q() -> list[str]:
        try:
            import dns.resolver
            import dns.reversename
            rev = dns.reversename.from_address(inp.value)
            ans = dns.resolver.resolve(rev, "PTR", lifetime=6.0)
            return [str(r).rstrip(".") for r in ans]
        except Exception:
            return []

    for n in (await asyncio.to_thread(_q))[:4]:
        e = Entity(type="domain", label=n, value=n, source="Reverse DNS", props={"record": "PTR"})
        out.entities.append(e)
        out.edges.append(Edge(source=inp.id, target=e.id, label="PTR"))
    return out


# ---------------------------------------------------------------- github profile
@register("github_user", "GitHub profile", {"username", "account"})
async def github_user(inp: Entity, ctx: Context) -> TransformResult:
    out = TransformResult()
    user = inp.value.split("/")[-1].strip().lstrip("@")
    if not user or "/" in user or "@" in user or " " in user:
        return out
    try:
        r = await ctx.http.get(
            f"https://api.github.com/users/{user}",
            headers={"User-Agent": UA, "Accept": "application/vnd.github+json"}, timeout=8.0,
        )
        if r.status_code != 200:
            return out
        d = r.json()
    except Exception:
        return out
    if d.get("type") not in ("User", "Organization"):
        return out

    if d.get("name"):
        p = Entity(
            type="person", label=d["name"], value=d.get("html_url", ""), source="GitHub",
            props={k: str(d[k]) for k in ("login", "bio", "public_repos", "followers") if d.get(k)},
        )
        out.entities.append(p)
        out.edges.append(Edge(source=inp.id, target=p.id, label="identity"))
    if d.get("company"):
        o = Entity(type="org", label=str(d["company"]).lstrip("@"), value=str(d["company"]), source="GitHub", props={})
        out.entities.append(o)
        out.edges.append(Edge(source=inp.id, target=o.id, label="works at"))
    if d.get("location"):
        loc = Entity(type="location", label=d["location"], value=d["location"], source="GitHub", props={"source": "profile"})
        out.entities.append(loc)
        out.edges.append(Edge(source=inp.id, target=loc.id, label="location"))
    if d.get("email"):
        em = Entity(type="email", label=d["email"], value=d["email"], source="GitHub", props={"public": "true"})
        out.entities.append(em)
        out.edges.append(Edge(source=inp.id, target=em.id, label="email"))
    if d.get("blog"):
        dom = str(d["blog"]).replace("https://", "").replace("http://", "").strip("/").split("/")[0]
        if dom and "." in dom:
            w = Entity(type="domain", label=dom, value=dom, source="GitHub", props={"via": "profile website"})
            out.entities.append(w)
            out.edges.append(Edge(source=inp.id, target=w.id, label="website"))
    return out


# ---------------------------------------------------------------- breach (XposedOrNot)
@register("email_breach", "XposedOrNot breaches", {"email"})
async def email_breach(inp: Entity, ctx: Context) -> TransformResult:
    out = TransformResult()
    email = inp.value.strip().lower()
    try:
        r = await ctx.http.get(
            f"https://api.xposedornot.com/v1/check-email/{email}",
            headers={"User-Agent": UA}, timeout=10.0,
        )
        if r.status_code != 200:
            return out
        d = r.json()
    except Exception:
        return out
    b = d.get("breaches")
    breaches = b[0] if isinstance(b, list) and b and isinstance(b[0], list) else (b if isinstance(b, list) else [])
    for name in breaches[:30]:
        e = Entity(
            type="breach", label=str(name), value=str(name), source="XposedOrNot",
            findings=[Finding("Breached in", str(name), "high", "XposedOrNot")],
        )
        out.entities.append(e)
        out.edges.append(Edge(source=inp.id, target=e.id, label="breached in"))
    return out


# ---------------------------------------------------------------- crypto wallet
@register("crypto_wallet", "Blockchain", {"crypto"})
async def crypto_wallet(inp: Entity, ctx: Context) -> TransformResult:
    out = TransformResult()
    addr = inp.value.strip()
    if addr.startswith("0x") and len(addr) == 42:
        try:
            r = await ctx.http.get(
                f"https://api.ethplorer.io/getAddressInfo/{addr}?apiKey=freekey",
                headers={"User-Agent": UA}, timeout=10.0,
            )
            d = r.json()
            bal = float(d.get("ETH", {}).get("balance", 0) or 0)
            tokens = d.get("tokens", []) or []
            e = Entity(
                type="org", label="Ethereum wallet", value=addr, source="Ethplorer",
                props={"balance_eth": f"{bal:.6f}", "tokens": str(len(tokens))},
                findings=[Finding("ETH balance", f"{bal:.6f} ETH", "low", "Ethplorer")],
            )
            out.entities.append(e)
            out.edges.append(Edge(source=inp.id, target=e.id, label="wallet"))
        except Exception:
            pass
    else:
        try:
            r = await ctx.http.get(
                f"https://blockchain.info/rawaddr/{addr}?limit=0",
                headers={"User-Agent": UA}, timeout=10.0,
            )
            if r.status_code != 200:
                return out
            d = r.json()
            bal = d.get("final_balance", 0) / 1e8
            ntx = d.get("n_tx", 0)
            recv = d.get("total_received", 0) / 1e8
            e = Entity(
                type="org", label="Bitcoin wallet", value=addr, source="blockchain.info",
                props={"balance_btc": f"{bal:.8f}", "tx_count": str(ntx), "total_received_btc": f"{recv:.8f}"},
                findings=[
                    Finding("BTC balance", f"{bal:.8f} BTC", "low", "blockchain.info"),
                    Finding("Transactions", str(ntx), "low", "blockchain.info"),
                ],
            )
            out.entities.append(e)
            out.edges.append(Edge(source=inp.id, target=e.id, label="wallet"))
        except Exception:
            pass
    return out


# ---------------------------------------------------------------- dns helper
async def _resolve(domain: str, rtype: str) -> list[str]:
    def _q() -> list[str]:
        try:
            import dns.resolver
            ans = dns.resolver.resolve(domain, rtype, lifetime=6.0)
            if rtype == "MX":
                return [str(r.exchange).rstrip(".") for r in ans]
            return [str(r).rstrip(".") for r in ans]
        except Exception:
            return []
    return await asyncio.to_thread(_q)
