# Security Policy

## Supported versions

| Version                                      | Status             |
|----------------------------------------------|--------------------|
| Current `main` and the latest tagged release | :white_check_mark: |
| Older tags                                   | :x:                |

Fixes land on `main` and ship as a new tag; older tags are not patched in place.

## Reporting a vulnerability

Report privately through GitHub: **Security → Report a vulnerability** on this repository. The process, and
other ways to reach the maintainer, are at [heyvaldemar.com/security](https://heyvaldemar.com/security/).

You can expect an acknowledgment within 7 days. This project does not operate a bounty program; researchers who
submit valid, responsibly disclosed reports receive public credit in the release notes and the changelog.

Please do not open public GitHub issues for security reports.

## What counts

The promise this project makes is narrow and checkable: a hook sends one signed datagram of eight fields per event,
and nothing from a tool's input, a prompt, a path or a file ever leaves the machine ([SCHEMA.md](SCHEMA.md),
[docs/threat-model.md](docs/threat-model.md)). Anything that breaks it is a vulnerability: a field that carries more
than it should, a way to make the hook send content, a way past the signature, replay or rate checks of the service,
a way to read the page or its stream without the token or password, a way out of the speech container's network.
`python3 tools/wire_check.py --show` is the test anyone can run, and `--syscalls` asks the kernel the same question; a
report that makes it print a planted secret, or a broken hook that both let through, is the strongest kind.

## Supply chain

GitHub Actions are pinned by commit SHA and kept current by Dependabot. Every release carries a `git archive` of its
tag, a keyless cosign signature over it and SLSA provenance, all made by `release-assets.yml` on GitHub's runner; the
release notes give the two commands that verify them. The service is Python's standard library only. Voice models are
fetched by `tts/fetch_models.py` and checked by size and sha256 before use; no image is published.

## Credentials

`config.json` (mode 600, in the office's data volume) holds the shared secret, the page token and, if set, the page
password's scrypt hash; each machine's `hook.conf` (mode 600) holds the secret it signs with. Neither is ever in git
(`.gitignore`), and `tools/init_config.py` makes them from the operating system's random source.
