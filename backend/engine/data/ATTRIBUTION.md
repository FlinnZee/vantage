# Bundled data: where it comes from and under which licence

Files in this folder that come from other projects, with their authors, licences, what
Vantage changed and which source reads them. Whoever adds or updates a bundled file adds or
updates its entry here.

## wmn-data.json: the WhatsMyName site list

- What it is: the list of sites, profile addresses and check rules that the WhatsMyName
  project maintains for finding where a username is registered. The WhatsMyName source
  (`whatsmyname` in `engine/transforms/footprint.py`) reads it. The Username footprint source
  in the same file checks Vantage's own list, `sites.json`, and does not read this one.
- Source: https://github.com/WebBreacher/WhatsMyName, file `wmn-data.json`, downloaded on
  2026-12-18 from
  https://raw.githubusercontent.com/WebBreacher/WhatsMyName/main/wmn-data.json
  (SHA-256 `a8b8385bee4b4c79f1fcdd458749ec89ba9d8dab94230353d09020b90b436324`, 691 sites).
- Authors: Copyright (C) 2015-2026 Micah Hoffman and the WhatsMyName contributors. The
  `authors` list inside the file names them.
- Licence: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0),
  https://creativecommons.org/licenses/by-sa/4.0/. The licence text the project ships is
  kept unchanged in the file's `license` field.
- Changes: none. The file is bundled exactly as published. When Vantage loads it, it
  leaves out sites marked NSFW, sites marked as not valid, sites whose check needs a POST
  request, sites that list an anti-automation protection or need request headers beyond
  Accept and Accept-Language, checks that send an API key or client ID taken from the site's
  own web app, plain-http sites, services that answer with leaked data, and sites Vantage's
  own list (`sites.json`) already checks. Checks that ask a sign-up form whether a name is
  free are kept, but a name they report as taken is only ever "likely". That selection
  happens in `engine/transforms/footprint.py` and does not alter the file.
- ShareAlike: CC BY-SA 4.0 applies to this file and to any adapted copy of it, which must
  be shared under the same licence with this attribution. It does not extend to the rest
  of Vantage, which only reads the file.
- Updating: replace the file with a newer copy from the same address, update the date,
  hash and site count above, and run the backend tests (`tests/test_footprint.py` checks
  the bundled list). Settings can also fetch a newer copy into the app's data folder
  (`engine/data_updates.py`); the bundled file is never changed by that.

## technologies.json: technology fingerprints

- What it is: the patterns Wappalyzer uses to recognise the software a website runs on
  (headers, cookies, meta tags, script addresses, URL and HTML), with the categories they
  belong to. The Technology fingerprint source (`tech` in `engine/transforms/net_tech.py`)
  reads it. No other source does.
- Source: Wappalyzer 6.10.54, the npm package `wappalyzer` (published 2023-01-15), files
  `categories.json` and `technologies/*.json`, taken in December 2026.
- Authors: Wappalyzer (Elbert Alias) and its contributors.
- Licence: MIT. The package's `package.json` declares MIT but ships no licence file. The
  notice is the project's own `LICENSE` at the commit that built 6.10.54 ("Build v6.10.54",
  9456c161eff853bf0ed7d21b9656d6e0945005b4, 2023-01-16, as kept in the project history at
  https://github.com/HTTPArchive/wappalyzer): "Copyright 2008 Wappalyzer" followed by the
  MIT permission text. The whole text is in `technologies.LICENSE.txt`. The project moved
  to GPL-3.0 on 2023-01-25 (commit eab30f369), so later releases and the community
  continuation (enthec/webappanalyzer) are not bundled, and this file is not updated.
- Changes: trimmed to the fields Vantage checks (cats, headers, cookies, meta, html,
  scriptSrc, url, implies, requires, requiresCategory, excludes), keeping every technology
  those imply or require, with the category names and priorities stored alongside. The
  patterns themselves are unchanged.

## subdomains-small.txt and subdomains-large.txt: subdomain wordlists

- What they are: the most common subdomain names, most common first. The Subdomain brute
  force source (`subdomains`) reads `subdomains-small.txt` (250 names) and Subdomain brute
  force, long list (`subdomains_large`) reads `subdomains-large.txt` (about 5,000 names), both
  in `engine/transforms/net_subdomains.py`.
- Source: SecLists, `Discovery/DNS/subdomains-top1million-5000.txt`,
  https://github.com/danielmiessler/SecLists, taken in December 2026.
- Authors: Copyright (c) 2018 Daniel Miessler and the SecLists contributors.
- Licence: MIT. The text is in `subdomains.LICENSE.txt`.
- Changes: lowercased, kept only valid DNS labels (one or two labels each), dropped
  "localhost" and duplicates, kept the order. `subdomains-small.txt` is the first 250 names
  of the same list.

## crypto_tags.json: sanctioned, mixer and scam crypto addresses

- What it is: three lists of crypto addresses: the US Treasury's sanctions list (OFAC SDN,
  1062 addresses, all assets), Tornado Cash (90 Ethereum addresses, a mixer that was on that
  list until March 2025) and the MyEtherWallet darklist (652 reported scam addresses).
- Who reads it: the Scam and sanctions lists source (`crypto_tags` in
  `engine/transforms/chain_tags.py`) checks the address itself. The transaction sources
  (`bitcoin_txs`, `litecoin`, `dogecoin`, `tron` and `solana`) check every wallet on the other
  side of the transactions they read, through `engine/transforms/chain_common.py`. The
  Blockchain lookup (`crypto`) and ENS sources do not read it.
- Sources: https://github.com/0xB10C/ofac-sanctioned-digital-currency-addresses (branch "lists",
  commit 4acd0ef8ec5f6801dd2f9bab8a6ed7130f043cb0 of 2026-11-20; Tornado Cash from commits
  0f512cc and 9afb975 of the same branch) and https://github.com/MyEtherWallet/ethereum-lists
  (`src/addresses/addresses-darklist.json`, commit 8f86cba9b58db79608ece8fa784775b3c41e2e26),
  taken on 2026-12-18.
- Licences: OFAC data is a work of the US government, public domain in the US (17 U.S.C. 105);
  the lists branch is MIT (Copyright (c) 2021 0xB10C); the darklist is MIT (Copyright (c) 2020
  MyEtherWallet). Both MIT texts are in `crypto_tags.LICENSE.txt`.
- Changes: merged, de-duplicated (EVM and bech32 addresses without case), sorted; darklist notes
  cut to 200 characters and dates written as YYYY-MM-DD. Details and the rebuild command are in
  `crypto_tags.LICENSE.txt`.

## dbip-country-lite.mmdb and dbip-asn-lite.mmdb: offline IP databases

- What they are: DB-IP's free IP to country and IP to AS number databases. The IP
  geolocation source (`ip_geo` in `engine/transforms/ip.py`) asks them first, through
  `engine/geo_offline.py`, so an address only leaves the machine when they do not know it.
- Not in the repository: the release build downloads them from
  `https://download.db-ip.com/free/dbip-country-lite-YYYY-MM.mmdb.gz` and
  `https://download.db-ip.com/free/dbip-asn-lite-YYYY-MM.mmdb.gz` (the month of the build)
  and puts them in this folder before the engine is packaged. Settings can fetch a newer
  month into the app's data folder; the copy with the later build date is used.
- Authors: DB-IP.com.
- Licence: Creative Commons Attribution 4.0 International (CC BY 4.0),
  https://creativecommons.org/licenses/by/4.0/. Credit: "IP Geolocation by DB-IP",
  https://db-ip.com. The app shows this credit in Settings with the other bundled lists.
- Changes: none. The files are only decompressed. The edition is the month in each file's
  `build_epoch` metadata, which the app shows as the build date.
