# Live Office

[![CI](https://github.com/heyvaldemar/live-office/actions/workflows/ci.yml/badge.svg)](https://github.com/heyvaldemar/live-office/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/heyvaldemar/live-office/badge)](https://scorecard.dev/viewer/?uri=github.com/heyvaldemar/live-office)

Your AI agents, on any screen, as people at desks. What leaves the machine to draw them is one signed datagram of eight fields, and not one of those fields comes from a tool's input.

Every AI agent session you run gets a desk in a pixel-art office. Its person walks in when the session starts, sits and types while the agent edits, stands at a terminal while it runs commands, raises a hand under an amber "!" when it waits for your permission or input, goes for coffee when it idles, and leaves when the session ends. A server room shows your servers' status, with optional read-only polling of Uptime Kuma or Healthchecks.

No model calls, no cloud. The service is the Python standard library (asyncio): UDP in, HTTP and Server-Sent Events out. The page is one canvas with no dependencies and no build step.

![A session walks in and sits down to type, another raises a hand under an amber "!" and the camera glides over to it, and one who is resting takes a coffee in the kitchen](docs/media/hero.gif)

**Get this look:** buy the LimeZu packs on itch.io ($12.50 at full price, $17.50 with the optional Exteriors) and run `tools/import_limezu.sh`. See [Art](#art).

*The demo's made-up team, drawn with those packs; none of their art is in this repository. This is the look that ships here:*

![The built-in look that ships in this repository: the same made-up team at noon](docs/screenshots/free-day.png)

## What leaves the machine

A hook event hands the hook everything: the command, the file being written, the prompt, the working folder. Live Office sends none of it. Each event becomes one UDP datagram, signed with HMAC-SHA256:

| Field | What it carries |
|---|---|
| `v` | schema version |
| `t` | time |
| `host` | a label you choose |
| `sid` | truncated sha256 of the session id |
| `proj` | keyed HMAC of the folder, so a folder name cannot be guessed |
| `ev` | event name |
| `kind` | coarse kind from the tool's name only: `edit`, `run`, `browser`, `web`, `read`, `agent`, `ask`, `other` |
| `wait` | `permission`, `input` or `null` |

Never sent: `tool_input`, `tool_response`, commands, paths, file names, URLs, prompts, titles, messages, `transcript_path`, `cwd`, model names. A datagram is 206 to 222 bytes whatever the input, a 41 KB Write included. The format is in [SCHEMA.md](SCHEMA.md). Titles reach the screen only through the optional names layer, a request of its own that you turn on yourself ([Names on the screen](#names-on-the-screen)).

On the screen, `I` opens the wire panel: the datagrams as they arrive, with their size and delay, and today's counts.

![The wire panel: each datagram's event, size (214 to 217 bytes here) and delay; the fields it carries and the ones it never does](docs/media/wire-panel.gif)

You do not have to believe the list. Run it:

```sh
python3 tools/wire_check.py --show
```

![python3 tools/wire_check.py --show: the table of events (51 at 1.4.0), every datagram, and the verdict that nothing planted came back](docs/media/wire-check-terminal.gif)

It runs the real hook on 52 events, each shaped the way one of eight CLIs documents its hook input, with secrets planted in them: a token in a Bash command, a password in a file being written, a prompt, private paths. It prints every datagram and fails if anything planted comes back. CI runs it on every change.

A socket sees only what is sent to it, so on Linux the check can also ask the kernel. `python3 tools/wire_check.py --syscalls` runs each event under strace and reads every system call: one UDP socket and one send, to the address in the hook's config, and beyond that only calls that read, allocate memory or ask the clock. It is a list of what the hook may ask, not of what it may not, so a way out nobody thought of fails too. And the check is shown its own bugs: `python3 tests/test_wire_check.py` breaks the hook nineteen ways, from an unkeyed folder hash to a second datagram for someone else, and fails unless every broken hook is refused.

The privacy claim is a test, not a paragraph.

## Quick start

```sh
git clone https://github.com/heyvaldemar/live-office.git
cd live-office
docker compose up -d
docker compose logs init        # prints the one-time page link http://localhost:8080/?t=<token>
```

I ran these four commands on a clean tree with Docker Desktop on 2026-12-03. The first start writes a config with fresh secrets from the OS random source into the office's data volume, once. Without the token the page answers 401.

After you have opened the link once, `http://localhost:8080/?demo` shows a made-up team on a made-up clock.

The office listens on 127.0.0.1 only. To reach it from a TV on your network, set `OFFICE_BIND=0.0.0.0`; the ports are `OFFICE_HTTP_PORT` and `OFFICE_UDP_PORT`.

On the screen, `F` is fullscreen, `T` cycles the eras and `Shift+T` (the hourglass) turns time travel on or off. `I` opens the wire panel: the last datagrams as they arrived, their size and delay, today's counts.

`+` and `-` (or the wheel) zoom the office together with its words and the dialog, in the LimeZu look and, in both looks, on a phone held upright; the LimeZu look's top bar goes with them. There Cmd or Ctrl with `+` and `-` does the same instead of the browser's own zoom, and with `0` goes back to the default. A− and A+ in the top bar (`[` and `]`) size the words alone.

## On a phone

Held upright, a phone or a tablet gets its own layout. The top bar keeps the count of who waits for you, and the buttons go into a menu under ☰. The building fills the screen from the bar to the dialog, and the camera comes to whoever waits for you, in the built-in look too. The recent events sit above the dialog.

<p align="center"><img src="docs/media/phones.png" width="560" alt="Two phones held upright: the LimeZu look at dusk and the built-in look at noon, each with the camera on the session that waits for you"></p>

A TV and a monitor keep the layout they had. I checked the upright layout in headless Chrome with phone viewports of 375×812 and 390×844 and a tablet's 768×1024.

## Put a hook on a machine

```sh
docker compose run --rm -T init hook --host laptop | python3 hook/install.py --conf - --cli claude,codex
```

`hook/install.py` only prepares files, in `./live-office-install`: a copy of the hook, `hook.conf` with mode 600, each CLI's settings with the hook added, and `INSTALL.txt` with the commands that put them in place after you read the diff. It edits nothing in place.

For another machine, add `--addr <the office's LAN IP>` to the `hook` command and set `OFFICE_BIND=0.0.0.0` on the office.

The hook is standard library only. It prints nothing, writes no files, always exits 0 and never waits for the service. An agent never stalls because the office is down.

The same hook serves Claude Code, Codex, Gemini CLI, Qwen Code, Crush, GitHub Copilot CLI, Factory Droid and Auggie. OpenCode, Amp and Cline are out of reach, because they use in-process plugins. Cursor and Kiro are not covered yet.

## Names on the screen

Off by default. The hook never sends a title, and the quick start reads none. To give each person on the screen its session's title and the step it is on, turn the names layer on for a machine:

```sh
docker compose run --rm -T init names --host laptop | python3 hook/install.py --names -
```

Use the same label as the machine's hook, and add `--url http://<the office's LAN IP>:8080` for another machine. As with the hook, `install.py` only prepares files: `tools/names_local.py`, `names.conf` with mode 600, and a timer that runs the tool every minute (a launchd agent on macOS, a systemd user timer on Linux). `INSTALL.txt` has the lines that start it, show what it would send, and turn it off.

The tool reads Claude Code's own files, and only three things in them:

| It reads | It sends |
|---|---|
| the title you gave a session with `/rename`, else the one Claude Code made for it | the title, up to 80 characters |
| the session's task list: the task in progress and the next pending one | both, up to 120 characters each |
| the working folder of a recent message, for `only=` | nothing |

It makes one POST to your own office, `/api/names/fresh?from=<label>`, with the names token from `names.conf`. It refuses a `names.conf` that others can read and never takes the token on a command line. Plain http goes only to an address off the internet (private, loopback, a VPN's shared range); anything else needs https. It sends when something changed and every 15 minutes otherwise. The key of each name is the same truncated sha256 of the session id that the datagram carries, so the office can put the name on the right person. Prompts, replies, commands, paths and tool output are never parsed. `only=~/work` in `names.conf` names only the sessions under that folder, and `steps=off` sends titles alone.

```sh
python3 tools/wire_check.py --names --show
```

![python3 tools/wire_check.py --names --show: one POST to /api/names/fresh with two titles and one task step, and the verdict that nothing planted came back](docs/media/names-wire-check.png)

It runs the real tool on made-up transcripts and task lists with the same planted secrets: a token in a command, a password in tool output, a prompt, a private folder, a task's description. It fails if anything but titles and steps reaches the office. CI runs it on every change.

Each machine keeps a layer of its own on the office, so two laptops never wipe each other's names. With `"rooms_by_folder": true` a named session stays in its folder's room. To turn names off, stop the timer and run `names_local.py --clear`, and the office forgets that machine's names.

This covers Claude Code; I checked the formats against its 2.1 code. Codex and the other CLIs keep their sessions in formats of their own, which the tool does not read, so their people stay nameless.

## Art

Two looks of the same office.

**One look is built in.** Characters, desks and most of the furniture come from Pixel Agents (MIT, © 2026 Pablo De Lucca, based on JIK-A-4's CC0 MetroCity characters). Everything else is drawn in code: the kitchen, the meeting room and the lounge (`tools/draw_props.py`), the rooms, the light by the hour, the seasons, the holidays, the eras.

![The same office and the same made-up team at noon: the built-in look on the left, the LimeZu look on the right](docs/media/free-vs-pack.png)

The LimeZu look, the one in the GIF at the top and most of the gallery, is cut from LimeZu's 16×16 packs, which you buy on [itch.io](https://limezu.itch.io):

| Pack | Full price, read 2026-12-03 |
|---|---|
| [Modern Office Revamped](https://limezu.itch.io/modernoffice) | $5.00 |
| [Modern Interiors](https://limezu.itch.io/moderninteriors), full version | pay what you want, $1.50 or more |
| [Modern User Interface](https://limezu.itch.io/modernuserinterface) | $6.00 |
| [Modern Exteriors](https://limezu.itch.io/modernexteriors) (optional: the houses across the street, a pigeon on the sill) | $5.00 |

The free version of Modern Interiors is non-commercial and not enough. Three of the packs were on sale the day I read these prices, until 2026-12-04 18:00 UTC; the itch.io page is the source, not this table. LimeZu's licence allows use in any project, forbids redistribution and requires credit, so with this look the page shows "Art: LimeZu · limezu.itch.io".

```sh
tools/import_limezu.sh ~/Downloads/limezu
docker compose up -d --build
```

The script cuts the packs into `web/assets-limezu.js` on your machine, a git-ignored file, with a local ImageMagick 7 or a small container with no network. It takes about 70 seconds. I checked it against the original office: from the same packs it produces identical images, and only the PNG timestamps differ.

This repository never contains a LimeZu pixel. The pictures drawn with the packs show what you get after the import.

## Themes, seasons, languages

Four eras of one office: today's cozy office, neon night, the 1970s mainframe hall, the 1990s cubicles. Cycle them with `T` or pick one with `?theme=neon|mainframe|cubicles|cozy`, and the office stays in that era. The theme button in the top bar names the era on screen, a year and a name: 1975 · Mainframe, 1995 · Cubicles, the office's own year · Today, 2077 · Neon.

The hourglass beside it (`Shift+T`) turns on time travel: the eras change by themselves every 10 minutes, with a jump between them, and the theme button follows. The browser remembers it, as it remembers the era. `?travel=<minutes>` travels at that pace for one visit, and `"theme": {"default": "travel", "every_min": 15}` in the config makes it the default.

![Eight views of the same office: today, the 1970s, the 1990s, neon night, four seasons, Halloween night, German on a 4K TV, and the built-in look beside the LimeZu one](docs/media/gallery.png)

*Every view but the left half of the last one is drawn with the LimeZu packs; all of them are the demo's made-up team.*

The seasons follow the month, and 22 holidays have their own look, all drawn in code in every era. Every screen gets the world's: Christmas, New Year's Eve fireworks, Valentine's Day, Lunar New Year, International Women's Day, Pi Day, St Patrick's Day, April Fools' Day, Easter on both the Western and the Orthodox date, Earth Day, Programmers' Day, Diwali, Halloween, and Hanukkah with a menorah on a window sill and a candle for each night. Canada and the United States get their own: Groundhog Day, Mother's Day, Father's Day, Canada Day and the Fourth of July with fireworks in their colours, Thanksgiving on each country's date, and a poppy on the windows for Remembrance Day and Veterans Day. The region comes from the browser's language (en-CA, fr-CA, en-US), or set it in the config with `"holidays": ["world", "ca", "us"]`.

I measured every era with every season and holiday in headless Chrome on a Mac, at 1080p and 4K. The cozy office, the 1970s and the 1990s draw a frame in under 0.64 ms. Neon night draws its people a second time over the light, with a rim of light, and takes up to 0.9 ms.

The screen is in English unless you pick another language with the language button: Russian, Spanish, German, French, Portuguese (Brazil), Chinese (simplified) or Japanese. The browser remembers the choice.

## Music

None is shipped. `web/music/` is yours to fill with mp3 files, which the page plays shuffled; `xmas-*.mp3` plays only from 1 December to 7 January. The original office's Pixabay picks are linked in [THIRD_PARTY.md](THIRD_PARTY.md), not included, because Pixabay's licence forbids redistributing a track on its own.

## Voices

Optional. Each session can say its short phrase in a neural voice of its own:

```sh
python3 -I tts/fetch_models.py --dest tts-models
docker compose --profile voices up -d --build
```

The speech server runs on an internal network with no way out, and the models are pinned by size and sha256. By default it speaks English, with the Kokoro voices (Apache-2.0). Russian voices are a separate, named download, and only two have a licence that allows any use, Piper denis and dmitri (CC0 datasets):

```sh
python3 -I tts/fetch_models.py --dest tts-models --include ru-denis --include ru-dmitri
```

The non-commercial ones (Silero, Piper ruslan) and Piper irina, whose licence reads "Unknown", stay off. Without the speech server the page uses the device's own voices.

## Trust

- [SECURITY.md](SECURITY.md) for private reporting. The threat model is [docs/threat-model.md](docs/threat-model.md).
- CI runs the tests, the wire check and the quick start on a clean runner. CodeQL and OpenSSF Scorecard run beside it.
- Every release is a `git archive` of its tag with a cosign keyless signature and SLSA provenance, verified in CI the way a stranger would verify it.
- The containers run read-only, as unprivileged users, with all capabilities dropped, `no-new-privileges`, and memory and process limits.

To check a release yourself, replace `<tag>`:

```sh
cosign verify-blob live-office-<tag>.tar.gz \
  --bundle live-office-<tag>.tar.gz.sigstore.json \
  --certificate-identity https://github.com/heyvaldemar/live-office/.github/workflows/release-assets.yml@refs/tags/<tag> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
slsa-verifier verify-artifact live-office-<tag>.tar.gz \
  --provenance-path live-office-<tag>.intoto.jsonl \
  --source-uri github.com/heyvaldemar/live-office --source-tag <tag>
```

## Layout

```text
hook/          live_office_hook.py, merge_settings.py, install.py
service/       server.py, Dockerfile, compose.yml (the quick start), config.example.json
web/           index.html, office.js (renderer), live.js, assets.js (the built-in art), voices.js, music.js
tts/           the speech server
tools/         wire_check.py, init_config.py, names_local.py, import_limezu.sh, fake_events.py, capture.mjs, draw_props.py
tests/
compose.yaml   SCHEMA.md   THIRD_PARTY.md   docs/threat-model.md
```

## License

[MIT](LICENSE). Third-party material and its licences are listed in [THIRD_PARTY.md](THIRD_PARTY.md).

**Maintained by [Vladimir Mikhalev](https://github.com/heyvaldemar)** · Docker Captain · CNCF Ambassador · IBM Champion · AWS Community Builder
