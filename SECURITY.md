# Security policy

Vantage is a tool people use to look into things, often from a machine they care about. A security
bug in it can hurt the person using it, so reports are taken seriously and handled privately.

## Supported versions

| Version | Gets security fixes |
|---|---|
| 2.x | Yes |
| 1.x | No. Please update to the [latest release](https://github.com/FlinnZee/vantage/releases/latest). |

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately through GitHub instead:

1. Open the [Security tab](https://github.com/FlinnZee/vantage/security) of this repository.
2. Choose **Report a vulnerability**.
3. Describe what you found, how to reproduce it, and what an attacker could do with it. A proof
   of concept helps a lot.

Only the maintainer can read the report. You will get a reply within a week, usually sooner.
When the fix is out, you will be credited in the release notes unless you would rather not be.

## What counts

Anything that lets someone harm a Vantage user or their machine, for example:

- reaching the local lookup engine without its per-launch token, or from a web page or another
  program;
- getting the engine to make requests to private, local or internal addresses (SSRF), or around
  the proxy the user set, or around Tor while **Route through Tor** is on;
- a saved API key leaking: into a result, a log, an exported report or case file, or to any host
  other than the service it belongs to;
- running script in the app window or in an exported HTML report (XSS, CSP bypass);
- a malicious website, profile, picture or case file that crashes Vantage, corrupts saved cases or
  reads files it should not;
- tampering with the installer, the update check or the release process;
- data from one case leaking into another, or surviving "Delete all cases".

## What does not

- Vulnerabilities in the third-party services Vantage queries. Report those to the service.
- A source being rate-limited, blocked or returning wrong data.
- The fact that Vantage can find public information. That is what it does; see
  [responsible use](INSTALL.md#use-it-responsibly).
- Attacks that need someone who already controls your user account or machine.

## Verifying a download

Every release lists the SHA-256 checksum of each installer and package in its notes and in
`SHA256SUMS.txt`, which is attached to the release.

On Windows, run this in PowerShell in your Downloads folder:

```powershell
Get-FileHash .\Vantage_2.1.0_x64-setup.exe -Algorithm SHA256
```

The hash it prints must match the one in the release notes exactly.

On Linux, download `SHA256SUMS.txt` into the same folder as the package and run:

```bash
sha256sum --check --ignore-missing SHA256SUMS.txt
```

It must print `OK` next to the file you downloaded.

If a check fails, do not run or install the file, and report it as above.

## Safe harbour

Research done in good faith to find and report a vulnerability under this policy is welcome. Test
against your own installation, do not access other people's data, and give a reasonable time to fix
the problem before you talk about it publicly (90 days, or sooner once a fix is released).
