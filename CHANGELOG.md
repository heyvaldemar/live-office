# Changelog

All notable changes to this project are recorded here. Versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.2.0] - 2026-12-03

- The theme button names the era on screen, a year and a name, in all eight languages: 1975 · Mainframe,
  1995 · Cubicles, the office's own year · Today, 2077 · Neon; in time travel it follows the jumps. On a TV whose
  bar is full, the brand plate and then A− A+ (also on `[` and `]`) give way first, so the bar keeps its font and
  one line; on a phone held upright the era is the menu's top row.
- Neon night: the people are drawn over the night's light and the signs' glow, opaque and in their own colours, with a
  rim of light one pixel wide; what stands in front of them still hides them. The wide blur of the glow, the violet
  veil and most of the night's darkening are gone, so the room reads; the night stays a neon night.
- The vignette over the scene is down to a breath at the corners in every theme.


- A phone or a tablet held upright gets its own layout: the top bar keeps the count of who waits for you and puts
  the buttons into a menu under ☰, the building fills the height, the camera comes to whoever waits for you (in the
  free look too), and the recent events sit above the dialog. A TV and a monitor keep theirs: with the LimeZu packs,
  1080p and 4K frames are the same pixel for pixel as in 1.0.0.
- The free look's kitchen, meeting room and lounge are furnished: a fridge that opens, a sink, coffee, a vending
  machine, water, small tables with chairs, a long table and boards, a wood stove and a fish tank, drawn in code
  by `tools/draw_props.py`.
- The camera's titles fit a narrow screen: one size smaller, then cut short.
- `tools/capture.mjs --fps N` takes frames on a stepped clock from a fixed instant with a seeded random, so the
  same command gives the same frames; `--dpr`, `--mobile`, `--js` and `--eval` for phones and layout checks.
- README: the GIF at the top is the cozy office at 20 frames a second, with a line under it on how to get that
  look; each LimeZu pack links to its own page; a section on phones. The README and the repository's description
  say AI agents, on any screen.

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
