# Threat model

Live Office puts every agent session you run on a TV or a monitor as a person at a desk. The point of the design is that the
picture costs nothing in privacy: what an agent reads, writes, runs and is asked never leaves the machine it runs on.
This page says what is protected, from whom, by what, and what is out of scope. The datagram itself is in
[SCHEMA.md](../SCHEMA.md).

## What is worth protecting

1. **The content of a session**: prompts, commands, file contents, paths, URLs, tool output, model replies. The most
   valuable thing on the machine, and the thing a dashboard would be tempted to show.
2. **What identifies you**: folder names (client and project names live there), host names, session titles and the
   steps of a session's task list.
3. **The screen**: who is working, on what kind of task, and when you are away.
4. **The machines**: the hook runs inside every agent's tool loop, on every tool call.

## Boundaries

```
agent CLI ──stdin──> hook (on the machine) ──UDP, 8 fields, HMAC──> office service ──SSE──> TV page
                                                                        └── HTTP, internal network only ──> speech server
names_local.py (optional, off) ──HTTPS, or HTTP off the internet, Bearer──┘
```

| Boundary | What crosses it | What never does |
|---|---|---|
| CLI → hook | the hook event JSON on stdin, everything the CLI chose to put there | nothing goes back: the hook prints nothing, writes no file, always exits 0 |
| hook → network | one datagram: `v`, `t`, `host`, `sid`, `proj`, `ev`, `kind`, `wait`, and its MAC; 206–222 bytes | `tool_input`, `tool_response`, commands, paths, file names, URLs, prompts, titles, messages, `transcript_path`, `cwd`, model names |
| service → page | people (an anonymous id, a room, a state, an action kind), the server room, today's counts | host labels and folder hashes (the wire panel shows the event, its size and delay, not who or where) |
| office → speech server | a short phrase the page asked to hear, over an internal Docker network with no route out | anything to the internet: the speech container has no network but that one |
| names tool → office (optional, off until `install.py --names`) | one POST per change, at least every 15 minutes: session titles (up to 80 characters) and the task in progress and the next one (up to 120), keyed by the datagram's `sid`, with the names token | prompts, replies, commands, paths, tool output, task descriptions, the working folder |

With `"rooms_by_folder": true` (on in the quick start's config), a session nobody named sits in one of eight rooms
chosen by its folder's keyed hash: three bits of HMAC(secret, folder). The screen learns which sessions probably share
a project, which is the point; nothing about the folder itself can be read from it without the secret. Set it to
`false` to keep every unnamed session in one room. A session named by the names tool keeps its folder's room.

## Threats and what answers each

| Threat | Answer | How to check it yourself |
|---|---|---|
| The hook leaks content (a bug, a new CLI field, a long input) | The hook builds the payload from a fixed list of fields; `kind` comes from the tool **name** only, never its input; identifying fields are read only at the top level of the JSON | `python3 tools/wire_check.py --show` runs the real hook on every CLI's events with planted secrets (a token in a command, a password in a file, a prompt, private paths) and fails if any of them comes back. CI runs it on every change |
| The hook sends or writes something beside the datagram (a second address, a connection, a file) | The hook opens one UDP socket, sends once and exits; it writes nothing | `python3 tools/wire_check.py --syscalls` reads the kernel's record of each run and refuses every system call that is not on its short list; `python3 tests/test_wire_check.py` breaks the hook eighteen ways and fails unless each is refused. CI runs both. It catches a mistake or a feature that drifts; a hook written to deceive can notice the tracer, so read the version you install |
| Someone on the network reads the datagrams | They carry no content, but they are signed, not encrypted: the event's name, the kind of work, the machine's label and the time can be read on the way. On a network that is not yours, send them through a VPN. `sid` is a truncated sha256 of the session id; `proj` is a keyed HMAC of the folder, so a folder name cannot be guessed from it without the secret | read the datagrams `wire_check.py --show` prints |
| Someone on the network forges people on the screen | Every datagram is signed (HMAC-SHA256 with the shared secret, or a per-host secret); the service drops a bad MAC, a timestamp more than 120 s off, a MAC already seen in 120 s (replay), and rate-limits senders | `python3 tests/test_service.py` (forged, stale, replayed, flooded) |
| A bad datagram crashes or bloats the service | It caps the datagram's size, parses only the eight fields, counts drops without logging their content, keeps state in memory with caps and evicts old hosts | the same tests |
| Someone opens the TV page | The page and its stream need the page token (a cookie after the first visit) or a password (scrypt hash in the config, a signed cookie for 90 days); the quick start binds to 127.0.0.1 unless you choose `OFFICE_BIND` | `curl -i http://localhost:8080/` answers 401 |
| A compromised service attacks the hosts | Nothing flows back to a hook: UDP one way, the hook never reads a reply. The containers run read-only, as an unprivileged user, with every capability dropped, `no-new-privileges`, memory and process limits | `docker inspect` the containers |
| The speech server phones home | It sits only on an `internal: true` network: no route to the internet. Models are fetched once, before, by `tts/fetch_models.py`, each checked by size and sha256 | `docker network inspect live-office_speech` |
| The names tool sends more than titles | It reads three kinds of line by their own record type (`custom-title`, `ai-title`, a message's `cwd`) and a task's `subject` and `status`, and builds the body from that fixed list; the folder only filters, it is never sent | `python3 tools/wire_check.py --names --show` runs the real tool on made-up transcripts and task lists with planted secrets and fails if any of them reaches the office. CI runs it on every change |
| The names token leaks, or the titles cross the internet | The token lives in `names.conf`, mode 600, which the tool refuses if others can read it; it never takes the token on a command line and never prints it. Plain http only to an address off the internet; anything else needs https | `python3 tests/test_names_local.py` |
| One machine's names wipe another's | Each machine posts with its own label (`?from=`) and keeps a layer of its own, at most 32; an empty post removes only that machine's layer | `python3 tests/test_service.py` |
| The hook slows the agent or breaks it | Standard library only, no imports beyond the built-in modules it needs, a non-blocking send, no waiting for the service, exit 0 whatever happens | `wire_check.py` prints the hook's time per event |
| Installing the hook breaks a CLI's settings | `hook/install.py` and `hook/merge_settings.py` read your settings and write a new file next to them for you to diff; they never edit in place; a guard hook named `guard.py` stays first | read the files in `live-office-install/` |
| The paid art leaks through this repository | It is not in it: `tools/import_limezu.sh` cuts it on your machine into a git-ignored file; the release archive is `git archive` of the tag, which cannot contain an ignored file | `git ls-files` |

## Out of scope

- A machine that is already compromised: whoever runs code as you can read your sessions without this project.
- The agent CLIs themselves, and what they send to their model providers. Live Office sees less than they do.
- Traffic analysis: someone who watches the network can tell that a host is busy, when, and with what kind of work. The
  datagram hides the content, not the activity.
- What a team makes of it. The office shows who is working and when, and with more than one person's machines that is
  information about people. Agree on it with them first, and label machines, not persons.
- A TV in a room other people walk through. The screen shows rooms and kinds of work (editing, running, waiting), and
  the optional names layer shows session titles you choose to send; place the screen accordingly.
- The optional names layer (`POST /api/names/fresh`, Bearer token) carries the titles and steps you chose to send;
  it is off until you run `hook/install.py --names` and start its timer, and the quick start never turns it on.
