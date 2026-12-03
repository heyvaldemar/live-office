# Changelog

All notable changes to this project are recorded here. Versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

- The README and the repository's description say AI agents, on a TV or a monitor: agents do more than code.

## [1.0.0] - 2026-12-03

The first public release.

- One signed datagram of eight fields per hook event, nothing from a tool's input (SCHEMA.md); the same hook for
  Claude Code, Codex, Gemini CLI, Qwen Code, Crush, Copilot CLI, Factory Droid and Auggie.
- `tools/wire_check.py`: runs the real hook on every CLI's events with planted secrets and prints each datagram.
- Quick start: `docker compose up -d` writes a config with fresh secrets and serves the TV page on 127.0.0.1;
  `/?demo` shows a made-up team.
- `hook/install.py` prepares the hook, its config and each CLI's settings in one folder and edits nothing in place.
- Free art built in: Pixel Agents' characters and furniture (MIT) and everything drawn in code. The LimeZu look
  from packs you buy, by `tools/import_limezu.sh`.
- Themes and eras (cozy, neon night, the 1970s mainframe hall, the 1990s cubicles, time travel), four seasons and
  seven holidays, eight screen languages (English by default), optional neural voices (English by default;
  Russian ones only by name, and only those any use allows).
- Signed releases (cosign keyless, SLSA provenance), CodeQL, OpenSSF Scorecard.
