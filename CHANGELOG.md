# Changelog

All notable changes to this project are recorded here. Versions follow [Semantic Versioning](https://semver.org/).

## [1.5.0] - 2026-12-29

- The page keeps its scale. A browser that drew slowly for a few seconds was moved to a smaller canvas at a fractional
  density (1.1 on a 1920×976 window of a density-2 screen), so everything shrank by a tenth, its pixels turned uneven,
  and it stayed so until a reload. The smaller canvas is now the screen's density over a whole number. The full size
  is tried again after 2 minutes, and only while frames are drawn fast; each time it proves slow the wait triples (6,
  then 18 minutes), up to an hour. A window moved to a screen of another density is redrawn at it.
- The same holds for the full size: a browser zoomed out below 100 % on a density-1 screen draws at the screen's own
  pixels (it drew at half of them, blurred), and a 5K screen gets an exact half instead of 1.5 pixels to one.
- One zoom for the whole office. Cmd or Ctrl with `+` and `-` moved the rooms and the browser's own zoom at once, and the
  words around them kept their size. Now the words and the dialog go with the rooms, and in the LimeZu look the top bar
  too: smaller with the whole office, up to half as big again up close, unchanged at the default step. Those keys no
  longer zoom the browser where the office can zoom, and with `0` they go back to the default. Other shortcuts with Cmd,
  Ctrl or Alt stay the browser's.
- A− and A+ stay in the top bar. When the bar was full they hid themselves, with no way back by mouse; now the bar
  closes the air between its buttons and takes a smaller font instead.
- The first press of `+` from the whole office enlarges it. A step no larger than the whole office is skipped.
- A browser plays no sound on a page nobody has touched. When a session speaks and the page may not, it says so
  (`voices: press any key`, or `tap the screen` where there are no keys), for 8 seconds, at most every five minutes,
  in all eight languages.
- A note at the top that is too long for a phone takes two lines instead of ending in an ellipsis.
- The wire check asks the kernel too. It listened only on its own socket, so a hook that also sent the input to a second
  address passed it, and passed every other test. `python3 tools/wire_check.py --syscalls` runs each event under strace
  and allows one UDP socket and one send, to the address in the hook's config, and beyond that only calls that read,
  allocate memory or ask the clock. It is a list of what is allowed: a first version listed what to refuse, and a hook
  that kept the input in a file's extended attribute passed it. The hook itself is unchanged and was clean.
- `tests/test_wire_check.py` shows the check its bugs: nineteen broken copies of the hook, every one refused, or CI
  fails.
- The check also verifies the signature and that nothing follows it, and compares the version, the machine's label, the
  folder's keyed hash and the time (within a minute of the clock), and the first line byte for byte against what the
  check builds itself: a field of the right shape, or one written twice, could carry the input.
  A tool nobody mapped (an MCP server's, whose name can name a client) must leave as `other`: 52 events.
- The threat model says plainly that datagrams are signed, not encrypted, and that an office for a team shows when
  people work.

## [1.4.0] - 2026-12-05

- Names on the screen, off by default. `tools/names_local.py` reads, on your own machine, the titles of your Claude
  Code sessions (the one you gave with `/rename`, else the one Claude Code made) and the step each is on from its task
  list, and sends them to your own office only, as one POST to `/api/names/fresh` with the names token from a
  `names.conf` of mode 600. It makes no model call, parses no prompt, reply, command or tool output, and the datagram
  is unchanged. `docker compose run --rm -T init names --host <label>` prints the conf, `hook/install.py --names -`
  prepares the tool and a timer (launchd on macOS, a systemd user timer elsewhere) as a step of its own, and
  `python3 tools/wire_check.py --names --show` shows the one request it makes, with planted secrets that must never
  come back. CI runs it.
- The office keeps a names layer per machine (`?from=<label>`, up to 32), so one machine's names never wipe
  another's, and with `"rooms_by_folder": true` a session named this way stays in its folder's room and shows its step.
- The threat model's table of boundaries is one table again: a paragraph had split it before its last row.

## [1.3.0] - 2026-12-04

- The office stays in the era you pick. Time travel through the eras is off by default and has a button of its own,
  an hourglass beside the era (`Shift+T`), titled in all eight languages; the browser remembers it, as it remembers
  the era. `T` now goes through the four eras only, and while the office travels it goes to the next era at once and
  the travel goes on from there. `?travel=<minutes>`, `?theme=travel` and `"theme": {"default": "travel"}` in the
  config still turn it on; `"every_min"` alone only sets its pace, so the quick start's config stays in one era.
  A browser that kept time travel from 1.2's `T` keeps travelling.
- Fifteen more holidays, drawn in code in every era (22 in all). Every screen gets International Women's Day, Pi
  Day, St Patrick's Day, April Fools' Day, Earth Day, Diwali (five days) and Hanukkah (a menorah on a window sill with
  a candle for each night). Canada and the United States get their own by region: Groundhog Day, Mother's Day,
  Father's Day, Canada Day and the Fourth of July (fireworks at night in their colours), Thanksgiving on each
  country's date, and Remembrance Day and Veterans Day (a poppy on each window, nothing more). The region comes from
  `"holidays": ["world", "ca", "us"]` in the config, `?holidays=ca,us`, or the browser's language. `?holiday=` takes
  the new names.
- Neon night redraws its people over the light only inside the box around them: the same pixels to the last one,
  about 0.05 ms a frame less. It still takes up to 0.9 ms a frame since 1.2.0's rim of light, while the other eras stay
  under 0.64 ms with every season and holiday; the README says so now instead of one figure for all.
- CHANGELOG: the 1.1.0 heading is back.

## [1.2.0] - 2026-12-03

- The theme button names the era on screen, a year and a name, in all eight languages: 1975 · Mainframe,
  1995 · Cubicles, the office's own year · Today, 2077 · Neon; in time travel it follows the jumps. On a TV whose
  bar is full, the brand plate and then A− A+ (also on `[` and `]`) give way first, so the bar keeps its font and
  one line; on a phone held upright the era is the menu's top row.
- Neon night: the people are drawn over the night's light and the signs' glow, opaque and in their own colours, with a
  rim of light one pixel wide; what stands in front of them still hides them. The wide blur of the glow, the violet
  veil and most of the night's darkening are gone, so the room reads; the night stays a neon night.
- The vignette over the scene is down to a breath at the corners in every theme.

## [1.1.0] - 2026-12-03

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
