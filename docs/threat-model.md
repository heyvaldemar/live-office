# Threat model

Live Office puts every agent session you run on a TV or a monitor as a person at a desk. The point of the design is that the
picture costs nothing in privacy: what an agent reads, writes, runs and is asked never leaves the machine it runs on.
This page says what is protected, from whom, by what, and what is out of scope. The datagram itself is in
[SCHEMA.md](../SCHEMA.md).

## What is worth protecting

1. **The content of a session**: prompts, commands, file contents, paths, URLs, tool output, model replies. The most
   valuable thing on the machine, and the thing a dashboard would be tempted to show.
2. **What identifies you**: folder names (client and project names live there), host names, session titles.
3. **The screen**: who is working, on what kind of task, and when you are away.
4. **The machines**: the hook runs inside every agent's tool loop, on every tool call.

## Boundaries

```
agent CLI ──stdin──> hook (on the machine) ──UDP, 8 fields, HMAC──> office service ──SSE──> TV page
                                                                        └── HTTP, internal network only ──> speech server
```

| Boundary | What crosses it | What never does |
|---|---|---|
| CLI → hook | the hook event JSON on stdin, everything the CLI chose to put there | nothing goes back: the hook prints nothing, writes no file, always exits 0 |
| hook → network | one datagram: `v`, `t`, `host`, `sid`, `proj`, `ev`, `kind`, `wait`, and its MAC; 206–222 bytes | `tool_input`, `tool_response`, commands, paths, file names, URLs, prompts, titles, messages, `transcript_path`, `cwd`, model names |
| service → page | people (an anonymous id, a room, a state, an action kind), the server room, today's counts | host labels and folder hashes (the wire panel shows the event, its size and delay, not who or where) |

With `"rooms_by_folder": true` (on in the quick start's config), a session nobody named sits in one of eight rooms
chosen by its folder's keyed hash: three bits of HMAC(secret, folder). The screen learns which sessions probably share
a project, which is the point; nothing about the folder itself can be read from it without the secret. Set it to
`false` to keep every unnamed session in one room.
| office → speech server | a short phrase the page asked to hear, over an internal Docker network with no route out | anything to the internet: the speech container has no network but that one |

## Threats and what answers each

| Threat | Answer | How to check it yourself |
|---|---|---|
| The hook leaks content (a bug, a new CLI field, a long input) | The hook builds the payload from a fixed list of fields; `kind` comes from the tool **name** only, never its input; identifying fields are read only at the top level of the JSON | `python3 tools/wire_check.py --show` runs the real hook on every CLI's events with planted secrets (a token in a command, a password in a file, a prompt, private paths) and fails if any of them comes back. CI runs it on every change |
| Someone on the network reads the datagrams | They carry no content. `sid` is a truncated sha256 of the session id; `proj` is a keyed HMAC of the folder, so a folder name cannot be guessed from it without the secret | read the datagrams `wire_check.py --show` prints |
| Someone on the network forges people on the screen | Every datagram is signed (HMAC-SHA256 with the shared secret, or a per-host secret); the service drops a bad MAC, a timestamp more than 120 s off, a MAC already seen in 120 s (replay), and rate-limits senders | `python3 tests/test_service.py` (forged, stale, replayed, flooded) |
| A bad datagram crashes or bloats the service | It caps the datagram's size, parses only the eight fields, counts drops without logging their content, keeps state in memory with caps and evicts old hosts | the same tests |
| Someone opens the TV page | The page and its stream need the page token (a cookie after the first visit) or a password (scrypt hash in the config, a signed cookie for 90 days); the quick start binds to 127.0.0.1 unless you choose `OFFICE_BIND` | `curl -i http://localhost:8080/` answers 401 |
| A compromised service attacks the hosts | Nothing flows back to a hook: UDP one way, the hook never reads a reply. The containers run read-only, as an unprivileged user, with every capability dropped, `no-new-privileges`, memory and process limits | `docker inspect` the containers |
| The speech server phones home | It sits only on an `internal: true` network: no route to the internet. Models are fetched once, before, by `tts/fetch_models.py`, each checked by size and sha256 | `docker network inspect live-office_speech` |
| The hook slows the agent or breaks it | Standard library only, no imports beyond the built-in modules it needs, a non-blocking send, no waiting for the service, exit 0 whatever happens | `wire_check.py` prints the hook's time per event |
| Installing the hook breaks a CLI's settings | `hook/install.py` and `hook/merge_settings.py` read your settings and write a new file next to them for you to diff; they never edit in place; a guard hook named `guard.py` stays first | read the files in `live-office-install/` |
| The paid art leaks through this repository | It is not in it: `tools/import_limezu.sh` cuts it on your machine into a git-ignored file; the release archive is `git archive` of the tag, which cannot contain an ignored file | `git ls-files` |

## Out of scope

- A machine that is already compromised: whoever runs code as you can read your sessions without this project.
- The agent CLIs themselves, and what they send to their model providers. Live Office sees less than they do.
- Traffic analysis: someone who watches the network can tell that a host is busy and when. The datagram hides what,
  not that.
- A TV in a room other people walk through. The screen shows rooms and kinds of work (editing, running, waiting), and
  the optional names layer shows session titles you choose to send; place the screen accordingly.
- The optional names layer (`POST /api/names/fresh`, Bearer token) carries names and steps you send on purpose; it
  is off unless you feed it, and nothing in this repository feeds it.
