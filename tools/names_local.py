#!/usr/bin/env python3
"""Names on the screen, off until you turn them on: your Claude Code sessions' titles and current steps, read from this
machine's own files and sent to your own office only. No model call, nothing from the hook: the datagram is unchanged.

    python3 tools/names_local.py                          # read the conf, send if anything changed (a timer runs this)
    python3 tools/names_local.py --dry-run --show         # print what would be sent, and where; send nothing
    python3 tools/names_local.py --clear                  # tell the office to forget this machine's names
    python3 tools/names_local.py --check                  # check the conf and say where it would send

The conf (default ~/.config/live-office/names.conf, mode 600: the tool refuses a file others can read), key=value lines:

    url=http://192.0.2.20:8080   the office as this machine reaches it; plain http only to an address off the
                                   internet (private, loopback, shared), anything else needs https
    token=...                      the office's names_token (docker compose run --rm -T init names prints the conf)
    host=laptop                    this machine's label: its own layer of names on the office
    only=~/work                    optional, repeatable: name only the sessions working under these folders
    steps=on                       off: titles only

What it reads, Claude Code's own formats (checked in its code, version 2.1, on 2026-12-05); <config> is
$CLAUDE_CONFIG_DIR or ~/.claude:
- <config>/projects/*/<session id>.jsonl changed in the last --hours (default 24), at most 100, the newest first. Of
  each transcript three kinds of line only: the title you gave the session with /rename ({"type":"custom-title"}), else
  the title Claude Code made for it ({"type":"ai-title"}), and the working folder of a recent message (`cwd`), used for
  `only=` and never sent. Prompts, replies, tool calls and their output are not parsed and never sent. A session with
  no title gets no name.
- Steps: <config>/tasks/<session id>/*.json, Claude Code's task list (`subject` and `status` only): the task in
  progress and the next pending one; else the older todo list, <config>/todos/<session id>-agent-<session id>.json
  (`content` and `status`). A list untouched for two hours sends no step.

What it sends: one POST to <url>/api/names/fresh?from=<host>, Bearer <token>, a JSON object
{sha256(session id)[:16]: {"name": title, "doing": step, "next": step}} and nothing else. The key is the same
truncated hash the hook's `sid` carries, so the office can join a name to a person. Titles are cut at 80 characters,
steps at 120. It sends only when that object changed, and at least every 15 minutes (the office forgets a step 20
minutes after it last heard it). It prints one line: counts and the HTTP status, never a title or the token.

Codex and the other CLIs the hook serves keep their sessions in their own formats; this tool does not read them, and
their people stay nameless. A session the hook keys by a host app's id (CLAUDE_CODE_HOST_SESSION_ID) stays nameless too.
Standard library only.
"""
import argparse
import glob
import hashlib
import ipaddress
import json
import mmap
import os
import re
import stat
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HOME = os.path.expanduser("~")
CONF = os.path.join(HOME, ".config", "live-office", "names.conf")
STATE = os.path.join(HOME, ".cache", "live-office", "names-state.json")
LIMIT = 100                    # transcripts read per run, the newest first
NAME_MAX, STEP_MAX = 80, 120
RESEND_S = 900                 # send at least this often, so the office keeps the steps (it forgets them after 20 min)
PLAN_FRESH_S = 2 * 3600        # a task list untouched this long sends no step
CWD_TRIES = 40                 # lines tried from a transcript's end for its working folder
SID = re.compile(r"[0-9A-Za-z][0-9A-Za-z_-]{7,63}")
LABEL = re.compile(r"[A-Za-z0-9._-]{1,32}")
TOKEN = re.compile(r"[A-Za-z0-9._~+/=-]{16,256}")
CUSTOM, AI = b'{"type":"custom-title"', b'{"type":"ai-title"'


class ConfError(Exception):
    pass


def url_ok(url):
    """None if names may go to this URL, else why not: https anywhere, plain http only to an address off the internet
    (an IP literal: loopback, private, link-local, shared; or localhost), no user, query or fragment, no path but /."""
    try:
        u = urllib.parse.urlsplit(url)
        host = u.hostname
        u.port
    except ValueError:
        return "not a URL"
    if u.scheme not in ("http", "https") or not host:
        return "not an http(s) URL"
    if u.username or u.password or u.query or u.fragment or u.path not in ("", "/"):
        return "only scheme://host[:port], no user, path or query"
    if u.scheme == "https" or host == "localhost":
        return None
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return "plain http only to an IP literal on a private network or to localhost; use https for a name"
    if not ip.is_global:                       # loopback, private, link-local, shared (100.64/10): not the internet
        return None
    return "plain http only on a private network (the token and the titles would cross the internet in clear)"


def read_conf(path):
    """The names.conf as a dict; ConfError when it is missing, readable by others, or not in its form."""
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError as e:
        raise ConfError("%s: %s" % (path, e.strerror))
    with os.fdopen(fd, encoding="utf-8") as f:
        st = os.fstat(f.fileno())
        if os.name == "posix" and (st.st_mode & (stat.S_IRWXG | stat.S_IRWXO)):
            raise ConfError("%s: others can read it (mode %o); chmod 600 it" % (path, st.st_mode & 0o777))
        text = f.read(65536)
    conf = {"only": [], "steps": "on"}
    for n, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        k, sep, v = line.partition("=")
        k, v = k.strip(), v.strip()
        if not sep or k not in ("url", "token", "host", "only", "steps"):
            raise ConfError("%s line %d: only url=, token=, host=, only= and steps= lines" % (path, n))
        if k == "only":
            conf["only"].append(os.path.realpath(os.path.expanduser(v)))
        else:
            conf[k] = v
    for k in ("url", "token", "host"):
        if not conf.get(k):
            raise ConfError("%s: %s= is missing" % (path, k))
    why = url_ok(conf["url"])
    if why:
        raise ConfError("%s: url= %s" % (path, why))
    if not TOKEN.fullmatch(conf["token"]):
        raise ConfError("%s: token= is not in its form (16 to 256 letters, digits and ._~+/=-)" % path)
    if not LABEL.fullmatch(conf["host"]):
        raise ConfError("%s: host= is a label of letters, digits, . _ - (up to 32)" % path)
    if conf["steps"] not in ("on", "off"):
        raise ConfError("%s: steps= is on or off" % path)
    return conf


def endpoint(conf):
    return conf["url"].rstrip("/") + "/api/names/fresh?from=" + conf["host"]


def tidy(s, n):
    if not isinstance(s, str):
        return ""
    return " ".join("".join(c if c.isprintable() else " " for c in s).split())[:n]


def line_at(mm, i):
    """The whole line of the transcript that holds byte i."""
    start = mm.rfind(b"\n", 0, i) + 1
    end = mm.find(b"\n", i)
    return mm[start: end if end >= 0 else len(mm)]


def last_record(mm, marker, field):
    """The `field` of the last line that starts with `marker` (a record Claude Code wrote whole, never text inside
    another line: a quote inside a JSON string is escaped there)."""
    i = len(mm)
    while True:
        i = mm.rfind(marker, 0, i)
        if i < 0:
            return ""
        if i == 0 or mm[i - 1:i] == b"\n":
            try:
                d = json.loads(line_at(mm, i))
            except ValueError:
                d = {}
            v = d.get(field) if isinstance(d, dict) else None
            if isinstance(v, str) and v.strip():
                return v
        if i == 0:
            return ""


def last_cwd(mm):
    """The top-level `cwd` of a recent message line; "" if none is found in the last few tries."""
    end = len(mm)
    for _ in range(CWD_TRIES):
        i = mm.rfind(b'"cwd":"', 0, end)
        if i < 0:
            return ""
        start = mm.rfind(b"\n", 0, i) + 1
        stop = mm.find(b"\n", i)
        stop = len(mm) if stop < 0 else stop
        end = start                                    # the next try looks above this line
        if mm[start:start + 1] != b"{" or stop - start > (4 << 20):
            continue
        try:
            d = json.loads(mm[start:stop])
        except ValueError:
            continue
        if isinstance(d, dict) and isinstance(d.get("cwd"), str):
            return d["cwd"]
    return ""


def transcript(path):
    """(title, cwd) of one transcript, read without loading it: two kinds of record and one folder."""
    try:
        with open(path, "rb") as f:
            if os.fstat(f.fileno()).st_size == 0:
                return "", ""
            mm = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
    except (OSError, ValueError):
        return "", ""
    try:
        title = last_record(mm, CUSTOM, "customTitle") or last_record(mm, AI, "aiTitle")
        return tidy(title, NAME_MAX), last_cwd(mm) if title else ""
    finally:
        mm.close()


def list_id(sid):
    return re.sub(r"[^a-zA-Z0-9_-]", "-", sid)


def steps_of(config, sid, now=None):
    """(doing, next) from the session's task list, or None: no list, nothing in progress, or untouched for two hours."""
    now = time.time() if now is None else now
    items, newest = [], 0
    files = glob.glob(os.path.join(config, "tasks", list_id(sid), "*.json"))
    if files:
        for f in files:
            try:
                newest = max(newest, os.path.getmtime(f))
                with open(f, encoding="utf-8") as fh:
                    d = json.load(fh)
            except (OSError, ValueError):
                continue
            if isinstance(d, dict):
                key = d.get("id") if isinstance(d.get("id"), str) else ""
                items.append(((0, int(key)) if key.isdigit() else (1, key), tidy(d.get("subject"), STEP_MAX), d.get("status")))
        items.sort(key=lambda x: x[0])
    else:
        f = os.path.join(config, "todos", "%s-agent-%s.json" % (sid, sid))
        try:
            newest = os.path.getmtime(f)
            with open(f, encoding="utf-8") as fh:
                d = json.load(fh)
        except (OSError, ValueError):
            return None
        for n, it in enumerate(d if isinstance(d, list) else []):
            if isinstance(it, dict):
                items.append(((0, n), tidy(it.get("content"), STEP_MAX), it.get("status")))
    if not items or now - newest > PLAN_FRESH_S:
        return None
    cur = next((i for i, it in enumerate(items) if it[2] == "in_progress" and it[1]), None)
    if cur is None:
        return None
    nxt = next((it[1] for it in items[cur + 1:] if it[2] == "pending" and it[1]), "")
    return items[cur][1], nxt


def under(path, roots):
    real = os.path.realpath(path) if path else ""
    return bool(real) and any(real == r or real.startswith(r.rstrip(os.sep) + os.sep) for r in roots)


def collect(config, hours, only=(), steps=True, now=None):
    """The body to send: {sha16(session id): {"name", "doing"?, "next"?}}, and how many sessions carry a step."""
    now = time.time() if now is None else now
    floor = now - hours * 3600
    found = []
    for f in glob.glob(os.path.join(config, "projects", "*", "*.jsonl")):
        sid = os.path.basename(f)[:-len(".jsonl")]
        try:
            mt = os.path.getmtime(f)
        except OSError:
            continue
        if mt >= floor and SID.fullmatch(sid):
            found.append((mt, sid, f))
    found.sort(reverse=True)
    body, told = {}, 0
    for _, sid, f in found[:LIMIT]:
        title, cwd = transcript(f)
        if not title or (only and not under(cwd, only)):
            continue
        key = hashlib.sha256(sid.encode("utf-8")).hexdigest()[:16]
        if key in body:
            continue
        body[key] = {"name": title}
        st = steps_of(config, sid, now) if steps else None
        if st:
            body[key]["doing"] = st[0]
            if st[1]:
                body[key]["next"] = st[1]
            told += 1
    return body, told


def post(url, token, data):
    req = urllib.request.Request(url, data, {"Authorization": "Bearer " + token, "Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except (OSError, ValueError):
        return 0                               # the office is down or out of reach: try again next round


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--conf", default=CONF)
    ap.add_argument("--config-dir", default=os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(HOME, ".claude"),
                    help="Claude Code's folder (default $CLAUDE_CONFIG_DIR or ~/.claude)")
    ap.add_argument("--hours", type=float, default=24)
    ap.add_argument("--state", default=STATE)
    ap.add_argument("--dry-run", action="store_true", help="send nothing")
    ap.add_argument("--show", action="store_true", help="with --dry-run: print the body that would be sent")
    ap.add_argument("--clear", action="store_true", help="send an empty list: the office forgets this machine's names")
    ap.add_argument("--check", action="store_true", help="check the conf and print where names would go")
    a = ap.parse_args(argv)
    try:
        conf = read_conf(os.path.expanduser(a.conf))
    except ConfError as e:
        print("names: %s" % e)
        return 2
    url = endpoint(conf)
    if a.check:
        print("names: the conf is in order; names would go to %s%s" % (url, ", titles only" if conf["steps"] == "off" else ""))
        return 0
    if a.clear:
        body, told = {}, 0
    else:
        body, told = collect(os.path.expanduser(a.config_dir), a.hours, conf["only"], conf["steps"] == "on")
    data = json.dumps(body, ensure_ascii=False, sort_keys=True).encode("utf-8")
    summary = "names: %d sessions, %d with a step" % (len(body), told)
    if a.dry_run:
        print(summary + ", dry run: POST %s, %d bytes" % (url, len(data)))
        if a.show:
            print(json.dumps(body, ensure_ascii=False, sort_keys=True, indent=1))
        return 0
    digest = hashlib.sha256((url + "\n").encode("utf-8") + data).hexdigest()
    try:
        with open(a.state, encoding="utf-8") as fh:
            st = json.load(fh)
    except (OSError, ValueError):
        st = {}
    if not a.clear and st.get("digest") == digest and time.time() - st.get("sent", 0) < RESEND_S:
        print(summary + ", unchanged")
        return 0
    code = post(url, conf["token"], data)
    print(summary + ", HTTP %d" % code)
    if code != 200:
        return 1
    os.makedirs(os.path.dirname(a.state) or ".", mode=0o700, exist_ok=True)
    tmp = a.state + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump({"digest": digest, "sent": time.time()}, fh)
    os.replace(tmp, a.state)
    return 0


if __name__ == "__main__":
    sys.exit(main())
