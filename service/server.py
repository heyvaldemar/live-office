#!/usr/bin/env python3
"""Live Office service: events in over UDP, a live office out over HTTP (Python stdlib only).

  UDP   signed datagrams from the hooks (SCHEMA.md); bad MAC, old time or a replay is dropped
  HTTP  GET /              the TV page (token cookie, set by /?t=<page_token>; with "page_auth": "none" the page,
                           /api/state and /api/stream need no token and the network in front decides who gets in;
                           with "page_auth": "password" the page shows a blurred office and asks for the password,
                           POST /api/login sets a signed cookie for 90 days, renewed on every visit)
        GET /api/state     one JSON snapshot
        GET /api/stream    server-sent events: a snapshot on every change
        GET /api/stats     anonymous daily counts (data_dir/stats/YYYY-MM-DD.json, 60 days), behind the same door
        POST /api/names    names of portfolio sessions from the map (Bearer names_token); replaces the map's list
        POST /api/names/fresh[?from=LABEL]  session titles from a machine within a minute (tools/names_local.py, the same
                           token): a layer of its own per machine (?from= its label; none is one layer of its own) under
                           the map's names, so a new session has a name before the next map round, and one machine's
                           post never wipes another's; with it, what a session does now and next (`doing`, `next`, from
                           its task list), kept in memory only, shown only on a row outside the personal room, gone 20
                           minutes after the machine last said it. With "rooms_by_folder" a session named this way keeps
                           its folder's room
        GET /api/tts/voices  the neural voices of the speech server next door (tts/server.py), [] without one
        POST /api/tts      {"voice", "text", "speed"}: a short phrase made into a clip (cached), answers {"clip"}
        GET /api/tts/<clip>.wav  that clip; all three behind the page's door
        GET /healthz       "ok" for the container health check, no token

No model calls and no outbound calls except the read-only polls of Uptime Kuma and Healthchecks
that the config names, and the speech server on the same host when tts_url is set. State lives in memory; the files
written are the optional names caches, the daily counts and the voice clips (data_dir/tts, at most tts_cache_mb).
Config is a JSON file (see config.example.json); nothing identifying is in this code.
"""
import argparse
import asyncio
import collections
import hashlib
import hmac
import json
import math
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
WEB_FILES = {"/": "index.html", "/index.html": "index.html", "/office.js": "office.js", "/assets.js": "assets.js",
             "/live.js": "live.js", "/music.js": "music.js", "/voices.js": "voices.js", "/officepixel.ttf": "officepixel.ttf",
             "/favicon.ico": "favicon.ico", "/icon-192.png": "icon-192.png",
             "/assets-limezu.js": "assets-limezu.js"}          # licensed art, present only where it was built
OPTIONAL_FILES = {"assets-limezu.js"}
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".ttf": "font/ttf", ".ico": "image/x-icon", ".png": "image/png"}
HOST_ROWS = 64                                  # rows in the per-host log counters
EVENTS = {"SessionStart", "SessionEnd", "PreToolUse", "PostToolUse", "Notification", "Stop", "SubagentStart",
          "SubagentStop", "UserPromptSubmit", "PreCompact"}
KINDS = {"edit", "run", "browser", "web", "read", "agent", "ask", "other", None}
WAITS = {"permission", "input", None}
SKEW_S = 120
PRE_BURST, PRE_RATE = 2000, 2000      # signature checks per second (burst, rate), for all senders together
MAX_SESSIONS = 500
STEP_MAX = 120                                  # a step from a session's task list: at most this many characters
STEP_TTL_MS = 20 * 60000                        # and forgotten this long after the Mac last sent it
TOOL_STICKY_S = 3.0           # after a tool ends the session still looks busy this long, then it is thinking
ZONES = {"flagship", "fleet", "upstream", "programs", "content", "career", "hub"}
FOLDER_ROOMS = ["hub", "flagship", "fleet", "upstream", "programs", "content", "career", "personal"]   # the page's order


def folder_room(proj):
    """A room for a session nobody named, from its folder's keyed hash (the datagram's proj): one project keeps its room,
    different projects spread over the eight. Only with "rooms_by_folder": true in the config; the folder itself is never
    known here, only HMAC(secret, folder)."""
    if not isinstance(proj, str) or not re.fullmatch(r"[0-9a-f]{16}", proj):
        return "personal"
    return FOLDER_ROOMS[int(proj, 16) % len(FOLDER_ROOMS)]
WIRE_KEEP = 12                  # the last accepted datagrams the page may show (the wire panel): schema fields, size, delay


def now_ms():
    return int(time.time() * 1000)


def parse_t(s):
    try:
        return datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc).timestamp() * 1000
    except Exception:
        return None


def rooms_of(cfg):
    """Room titles from the config ("rooms": {"<zone>": {"ru": "...", "en": "..."}}), for an office that is not the portfolio's;
    only the known zones, short plain titles. Without it the page keeps its own titles."""
    out = {}
    for z, v in (cfg.get("rooms") or {}).items():
        if z not in ZONES | {"personal"} or not isinstance(v, dict):
            continue
        t = {k: re.sub(r"\s+", " ", v[k]).strip()[:32] for k in ("ru", "en") if isinstance(v.get(k), str) and v[k].strip()}
        if t:
            out[z] = t
    return out


THEMES = {"cozy", "neon", "mainframe", "cubicles", "travel"}


def theme_of(cfg):
    """The page's default theme from the config ("theme": "neon" or {"default": "travel", "every_min": 15}). The page alone
    paints it and a choice made on the screen by key wins; nothing of it comes from or goes to the hooks. Known names only."""
    v = cfg.get("theme")
    if isinstance(v, str):
        v = {"default": v}
    if not isinstance(v, dict):
        return None
    name = str(v.get("default") or "").strip().lower()
    if name not in THEMES:
        return None
    out = {"default": name}
    every = v.get("every_min")
    if isinstance(every, (int, float)) and not isinstance(every, bool) and 0.1 <= every <= 1440:
        out["every_min"] = round(float(every), 2)
    return out


REGIONS = ("world", "ca", "us")


def holidays_of(cfg):
    """The regions whose holidays the page shows ("holidays": ["world", "ca", "us"]); the world's own days are always on and
    without the key the page goes by the browser's language. Known names only, in this order; nothing of it comes from or
    goes to the hooks."""
    v = cfg.get("holidays")
    if isinstance(v, str):
        v = [v]
    if not isinstance(v, list):
        return None
    got = {x.strip().lower() for x in v if isinstance(x, str)}
    out = [r for r in REGIONS if r in got]
    return out or None


def sha16(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


FRESH_SOURCES = 32                              # machines that may keep a fresh names layer at once


def fresh_layers(data):
    """The fresh names cache as {source: {sid: name}}: the file is {"v": 2, "by": {...}}; the one-layer file written
    before 1.4.0 ({sid: name}) is the layer of the source without a label."""
    if isinstance(data, dict) and data.get("v") == 2 and isinstance(data.get("by"), dict):
        return {k: v for k, v in data["by"].items() if isinstance(k, str) and isinstance(v, dict)}
    return {"": data} if isinstance(data, dict) and data else {}


class Session:
    __slots__ = ("sid", "host", "proj", "first", "last", "state", "kind", "wait", "in_tool", "tool_end", "helpers", "ended",
                 "state_since")

    def __init__(self, sid, host, proj, t):
        self.sid, self.host, self.proj = sid, host, proj
        self.first = self.last = self.state_since = t
        self.state, self.kind, self.wait = "idle", None, None
        self.in_tool, self.tool_end, self.helpers, self.ended = False, 0, 0, False


class Office:
    def __init__(self, cfg):
        self.cfg = cfg
        self.secret = cfg["secret"].encode()
        # optional: one secret per host label; a datagram signed with it must carry that label, so one host cannot speak for another
        self.host_secrets = {k: v.encode() for k, v in (cfg.get("host_secrets") or {}).items() if len(v) >= 16}
        self.sessions = {}
        self.names = {}
        self.fresh = {}                         # source -> {sid -> {"name", "name_en"}}: titles from a machine, under the map's names
        self.steps = {}                         # source -> {sid -> {"doing", "next", "at"}}: what a session does, memory only, never written
        self.hosts_seen = {}                    # host label -> last event time (ms)
        self.open_by_host = {}                  # host label -> {sid: last event (ms)} of sessions started and not ended
        self.host_stats = {}                    # host label -> counters of datagrams that passed the signature check (for the log line)
        self.hosts_evicted = 0
        self.evicted_failures = {"stale": 0, "replay": 0, "wrong_host": 0}
        self.known_hosts = set(self.host_secrets) | {sv["host"] for sv in cfg.get("servers", []) if sv.get("host")}
        for h in self.known_hosts:
            self.hs(h)
        self.servers = {}                       # server id -> {"status", "since", "seen"}
        self.seen_macs = {}
        self.drops = {"bad_mac": 0, "stale": 0, "replay": 0, "malformed": 0, "rate": 0}
        self.accepted = 0
        self.wire = collections.deque(maxlen=WIRE_KEEP)   # what the last datagrams were: their own coarse fields, nothing else
        self.wire_bytes, self.wire_since = 0, now_ms()
        self.version = 0
        self.waiters = set()
        self.page_mode = cfg.get("page_auth", "token")
        self.page_open = self.page_mode == "none"                      # an explicit choice; an empty token never opens the page
        # the page cookie of the password mode: a signed expiry, no state on the server; a new password ends every old cookie
        self.cookie_key = hmac.new(str(cfg["secret"]).encode(), b"page-cookie:" + str(cfg.get("page_password_hash", "")).encode(), hashlib.sha256).digest()
        self.login_fails = []
        self.login_lock = asyncio.Lock()                             # one scrypt check at a time
        self.login_waiting = 0
        self.tokens = (str(cfg.get("page_token") or "").encode(), cfg["names_token"].encode())
        self.bucket, self.bucket_t = 300.0, time.monotonic()
        self.pre, self.pre_t = float(PRE_BURST), time.monotonic()
        self.names_file = os.path.join(cfg["data_dir"], "names.json") if cfg.get("data_dir") else None
        self.stats = DayStats(os.path.join(cfg["data_dir"], "stats")) if cfg.get("data_dir") else None
        if self.names_file and os.path.exists(self.names_file):
            try:
                self.names = json.load(open(self.names_file, encoding="utf-8"))
            except Exception:
                self.names = {}
        self.tts = Tts(cfg) if cfg.get("tts_url") else None
        self.rooms = rooms_of(cfg)
        self.theme = theme_of(cfg)
        self.holidays = holidays_of(cfg)
        self.fresh_file = os.path.join(cfg["data_dir"], "names-fresh.json") if cfg.get("data_dir") else None
        if self.fresh_file and os.path.exists(self.fresh_file):
            try:
                self.fresh = fresh_layers(json.load(open(self.fresh_file, encoding="utf-8")))
            except Exception:
                self.fresh = {}

    def hs(self, host):
        """Per-host counters for the log line, for labels of datagrams whose signature passed. They decide nothing: what is accepted
        or refused is settled before, and the global `drops` count everything. Labels named in the config (host secrets, servers)
        are pinned: they have rows from the start, outside the cap, and are never evicted. Any other label can be claimed by a
        holder of the shared secret, so those rows are capped at HOST_ROWS; when full, the row with the least failure evidence
        goes first (then the oldest), and its failure counts are kept in `evicted_failures` so nothing is lost silently."""
        st = self.host_stats.get(host)
        if st is None:
            if host not in self.known_hosts and len(self.host_stats) - len(self.known_hosts) >= HOST_ROWS:
                victims = [h for h in self.host_stats if h not in self.known_hosts]
                v = min(victims, key=lambda h: (self.host_stats[h]["stale"] + self.host_stats[h]["replay"]
                                               + self.host_stats[h]["wrong_host"], self.host_stats[h]["last"]))
                for k in ("stale", "replay", "wrong_host"):
                    self.evicted_failures[k] += self.host_stats[v][k]
                del self.host_stats[v]
                self.hosts_evicted += 1
            st = self.host_stats[host] = {"accepted": 0, "via_shared": 0, "stale": 0, "replay": 0, "wrong_host": 0, "last": 0.0}
        return st

    def host_report(self, now):
        """Counts and ages only: per host label, what passed the signature check and what was refused after it."""
        return {h: {**{k: v for k, v in st.items() if k != "last"}, "age_s": int(now - st["last"]) if st["last"] else None}
                for h, st in self.host_stats.items()}

    def bump(self, host, key):
        st = self.hs(host)
        if key in st:
            st[key] += 1

    # ------------------------------------------------------------ ingest
    def ingest(self, data, src=""):
        now = time.time()                      # wall clock: only for the timestamps in the datagram
        mono = time.monotonic()                # budgets use the monotonic clock; a step of the wall clock cannot refill or drain them
        if len(data) > 600:
            self.drops["malformed"] += 1
            return False
        # A budget for the work of checking signatures, shared by everything that arrives. It bounds the CPU a flood can
        # use. It is not keyed on the source address, which on UDP anyone can forge, so no address can be locked out.
        self.pre = min(PRE_BURST, self.pre + max(0.0, mono - self.pre_t) * PRE_RATE)
        self.pre_t = mono
        if self.pre < 1:
            self.drops["rate"] += 1
            return False
        self.pre -= 1
        payload, nl, mac = data.rpartition(b"\n")
        if not nl:
            self.drops["malformed"] += 1
            return False
        mac = mac.strip()                          # one normalised form for the check and for the replay cache
        bound = None                              # the host label a matching per-host secret belongs to
        ok = hmac.compare_digest(hmac.new(self.secret, payload, hashlib.sha256).hexdigest().encode(), mac)
        if not ok:
            for label, sec in self.host_secrets.items():
                if hmac.compare_digest(hmac.new(sec, payload, hashlib.sha256).hexdigest().encode(), mac):
                    ok, bound = True, label
                    break
        if not ok:
            self.drops["bad_mac"] += 1
            return False
        try:
            e = json.loads(payload.decode("ascii"))
            assert isinstance(e, dict) and e.get("v") == 1
            ev, sid, host, proj = e["ev"], e["sid"], e["host"], e.get("proj", "")
            kind, wait = e.get("kind"), e.get("wait")
            assert ev in EVENTS and kind in KINDS and wait in WAITS
            assert re.fullmatch(r"[0-9a-f]{16}", sid) and re.fullmatch(r"[A-Za-z0-9._-]{1,32}", host)
            assert re.fullmatch(r"[0-9a-f]{0,16}", proj)
            t = parse_t(e["t"])
            assert t is not None
        except Exception:
            self.drops["malformed"] += 1
            return False
        if bound is not None and host != bound:
            self.drops["bad_mac"] += 1
            self.bump(bound, "wrong_host")
            return False
        # accepted events have their own, smaller budget
        self.bucket = min(300.0, self.bucket + max(0.0, mono - self.bucket_t) * 200)
        self.bucket_t = mono
        if self.bucket < 1:
            self.drops["rate"] += 1
            return False
        self.bucket -= 1
        if abs(now * 1000 - t) > SKEW_S * 1000:
            self.drops["stale"] += 1
            self.bump(host, "stale")
            return False
        for k in [k for k, v in self.seen_macs.items() if now - v > SKEW_S * 2]:
            del self.seen_macs[k]
        if mac in self.seen_macs:
            self.drops["replay"] += 1
            self.bump(host, "replay")
            return False
        self.seen_macs[mac] = now
        # the wire panel: what came in, as the datagram said it (no host label, no project hash), its size and how late it came
        self.wire_bytes += len(data)
        self.wire.append({"at": int(now * 1000), "sid": sid, "ev": ev, "kind": kind, "wait": wait, "bytes": len(data),
                          "delay": max(0, int(round(now * 1000 - t)))})
        self.apply(ev, sid, host, proj, kind, wait, now * 1000)
        if self.stats:
            self.stats.record(ev, sid, kind, wait, t, now * 1000)
        self.accepted += 1
        self.bump(host, "accepted")
        if bound is None:
            self.bump(host, "via_shared")          # label claimed under the shared secret; with per-host secrets this should stay 0
        st = self.hs(host)
        if st:
            st["last"] = now
        return True

    def apply(self, ev, sid, host, proj, kind, wait, t):
        s = self.sessions.get(sid)
        if s is None:
            if len(self.sessions) >= MAX_SESSIONS:
                oldest = min(self.sessions.values(), key=lambda x: x.last)
                del self.sessions[oldest.sid]
            s = self.sessions[sid] = Session(sid, host, proj, t)
        s.host, s.last, s.ended = host, t, False
        self.hosts_seen[host] = t
        # open sessions per label, for the silent check: only the labels the config names; only that label's own SessionEnd
        # or the open_max_h age-out removes one, so no other label (nor churn elsewhere) can clear its record
        if host in self.known_hosts:
            opened = self.open_by_host.setdefault(host, {})
            if ev == "SessionEnd":
                opened.pop(sid, None)
            elif sid in opened or len(opened) < MAX_SESSIONS:
                opened[sid] = t
        prev = s.state

        def go(state):
            s.state = state
            if state != prev:
                s.state_since = t
        if ev == "SessionStart":
            s.helpers, s.in_tool, s.wait = 0, False, None
            go("idle")
        elif ev == "UserPromptSubmit":
            s.wait, s.in_tool = None, False
            go("think")
        elif ev == "PreCompact":                 # it folds its context away: tidying the desk until its next event
            s.wait, s.in_tool = None, False
            go("tidy")
        elif ev == "PreToolUse":
            s.in_tool, s.kind, s.wait = True, kind or "other", None
            go("work")
        elif ev == "PostToolUse":
            s.in_tool, s.tool_end, s.wait = False, t, None
            go("work")
        elif ev == "Notification":
            if wait:
                s.wait = wait
                go("wait")
        elif ev == "Stop":
            s.in_tool, s.wait, s.helpers = False, None, 0
            go("idle")
        elif ev == "SubagentStart":
            s.helpers += 1
        elif ev == "SubagentStop":
            s.helpers = max(0, s.helpers - 1)
        elif ev == "SessionEnd":
            s.ended = True
            go("away")
        self.changed()

    # ------------------------------------------------------------ names from the map, and fresh titles from the Mac
    FIELDS = ("name", "goal", "now", "needs_him", "state", "name_en", "now_en", "needs_him_en", "updated")

    def set_names(self, body, fresh=False, source=""):
        """The map's list (fresh=False) replaces the map's names; a machine's titles (fresh=True) replace that machine's
        fresh layer only (source: its label, "" without one), and an empty list removes the layer. A name from the map
        always wins; a fresh one carries a name and nothing else, in the personal room or, with "rooms_by_folder", in
        its folder's room."""
        data = json.loads(body.decode("utf-8"))
        assert isinstance(data, dict) and len(data) <= 500
        if fresh and data and source not in self.fresh and len(self.fresh) >= FRESH_SOURCES:
            raise ValueError("too many sources")
        clean, steps, at = {}, {}, now_ms()
        for k, v in data.items():
            if not re.fullmatch(r"[0-9a-f]{16}", k) or not isinstance(v, dict):
                continue
            if fresh:
                clean[k] = {f: str(v.get(f) or "")[:200] for f in ("name", "name_en")}
                st = {f: " ".join(str(v.get(f) or "").split())[:STEP_MAX] for f in ("doing", "next")}
                if st["doing"]:
                    steps[k] = dict(st, at=at)
            else:
                clean[k] = {f: str(v.get(f) or "")[:200] for f in self.FIELDS}
        path = self.fresh_file if fresh else self.names_file
        if fresh:
            for layers, new in ((self.fresh, clean), (self.steps, steps)):
                if new:
                    layers[source] = new
                else:
                    layers.pop(source, None)
        else:
            self.names = clean
        if path:
            tmp = path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"v": 2, "by": self.fresh} if fresh else clean, f, ensure_ascii=False)
            os.replace(tmp, path)
        self.changed()
        return len(clean)

    def name_of(self, sid):
        nm = self.names.get(sid)
        if nm:
            return nm
        for layer in self.fresh.values():
            fr = layer.get(sid)
            if fr and fr.get("name"):
                return {"name": fr["name"], "name_en": fr.get("name_en", ""), "goal": "personal", "now": "", "needs_him": "", "state": "",
                        "updated": "", "fresh": True}
        return None

    def step_of(self, sid):
        for layer in self.steps.values():
            if sid in layer:
                return layer[sid]
        return None

    # ------------------------------------------------------------ servers (read-only polls)
    def set_server_status(self, sid, status, since=None):
        cur = self.servers.get(sid)
        t = now_ms()
        if cur is None or cur["status"] != status:
            self.servers[sid] = {"status": status, "since": since or t, "seen": t}
            self.changed()
        else:
            cur["seen"] = t
            if since and status == "down":
                cur["since"] = since

    # ------------------------------------------------------------ snapshot
    def snapshot(self):
        t = now_ms()
        ttl = self.cfg["session_ttl_min"] * 60000
        people = []
        where = {sv["host"]: sv.get("label", "Сервер") for sv in self.cfg.get("servers", []) if sv.get("host")}   # the anonymous server titles of the page
        for s in list(self.sessions.values()):
            age = t - s.last
            if s.ended and age > 60000 or age > ttl * 4:
                del self.sessions[s.sid]
                continue
            away = s.ended or age > ttl
            state = "away" if away else s.state
            if state == "work" and not s.in_tool and t - s.tool_end > TOOL_STICKY_S * 1000:
                state = "think"
            nm = self.name_of(s.sid)
            zone = nm["goal"] if nm and nm["goal"] in ZONES else "personal"
            if (not nm or nm.get("fresh")) and self.cfg.get("rooms_by_folder") is True:   # no room from a name: its folder's room
                zone = folder_room(s.proj)
            shown = bool(nm) and (zone != "personal" or nm.get("goal") == "personal")      # the name, in both languages
            full = bool(nm) and zone != "personal"                                          # what it does and needs: portfolio rows only
            st = self.step_of(s.sid) if full and not away else None                         # its task list's step, while its machine keeps saying it
            if st and t - st["at"] > STEP_TTL_MS:
                st = None
            people.append({
                "id": s.sid, "name": nm["name"] if shown else "", "name_en": nm.get("name_en", "") if shown else "",
                "now_en": nm.get("now_en", "") if full else "", "note_en": nm.get("needs_him_en", "") if full else "",
                "zone": zone, "state": state,
                "action": s.kind if state in ("work",) else None, "wait": s.wait if state == "wait" else None,
                "helpers": s.helpers, "now": nm["now"] if nm and zone != "personal" else "",
                "doing": st["doing"] if st else "", "next": st["next"] if st else "",
                "since": int(s.state_since), "where": where.get(s.host, self.cfg.get("home_host_title", "Mac")), "note": nm["needs_him"] if nm and zone != "personal" else "",
                "updated": (nm.get("updated", "") if re.fullmatch(r"\d{4}-\d{2}-\d{2}", nm.get("updated", "")) else "") if full else "",
            })
        for h in list(self.open_by_host):                    # a session never ended (a killed process) counts for open_max_h hours
            opened = self.open_by_host[h]
            for k in [k for k, last in opened.items() if t - last > self.cfg.get("open_max_h", 24) * 3600000]:
                del opened[k]
            if not opened:
                del self.open_by_host[h]
        servers = []
        for sv in self.cfg.get("servers", []):
            cur = self.servers.get(sv["id"])
            status = cur["status"] if cur and t - cur["seen"] < self.cfg["poll_seconds"] * 4000 else "unknown"
            since = cur["since"] if cur else None
            # silent: monitoring says up, a session was started there and not ended, and the host has said nothing for a while;
            # a host where nobody works is simply up. A session never ended (a killed process) counts for open_max_h hours.
            opened = self.open_by_host.get(sv.get("host", ""), {})
            seen = max(opened.values()) if opened else None
            if status == "up" and sv.get("expect_events") and seen is not None and t - seen > self.cfg["silent_after_min"] * 60000:
                status, since = "silent", seen
            if self.stats:
                self.stats.server(sv["id"], status)
            servers.append({"id": sv["id"], "label": sv.get("label", "Сервер"), "status": status, "since": since})
        return {"t": t, "version": self.version, "people": people, "servers": servers,
                "serversTitle": self.cfg.get("servers_title", "Серверная"), "rooms": self.rooms, "theme": self.theme,
                "holidays": self.holidays,
                "stats": {"accepted": self.accepted, "drops": dict(self.drops), "sessions": len(self.sessions)},
                "wire": {"recent": list(self.wire), "accepted": self.accepted, "bytes": self.wire_bytes, "since": self.wire_since,
                         "refused": sum(self.drops.values())}}

    def changed(self):
        self.version += 1
        for w in list(self.waiters):
            w.set()


# ---------------------------------------------------------------- UDP
class Udp(asyncio.DatagramProtocol):
    def __init__(self, office):
        self.office = office

    def datagram_received(self, data, addr):
        try:
            self.office.ingest(data, addr[0])
        except Exception:
            self.office.drops["malformed"] += 1


# ---------------------------------------------------------------- HTTP
STATUS = {200: "OK", 204: "No Content", 302: "Found", 400: "Bad Request", 401: "Unauthorized", 404: "Not Found", 500: "Internal Server Error",
          405: "Method Not Allowed", 413: "Payload Too Large", 429: "Too Many Requests", 206: "Partial Content",
          416: "Range Not Satisfiable"}
COOKIE_S = 7776000                    # 90 days, renewed on every visit to the page
SCRYPT = (2 ** 14, 8, 1)


# ---------------------------------------------------------------- anonymous daily counts (for the article)
class DayStats:
    """Daily aggregates only: how many sessions were active, how often and how long they waited for him, how often a
    server went silent, events by kind, how late events arrive. Session ids live in memory for the day (to count them
    once) and never reach the file; no project hash, host label or name is ever kept. Days are UTC; files stay 60 days."""

    KIND_KEYS = ("edit", "run", "browser", "web", "read", "agent", "ask", "other")
    MAX_SESSIONS_DAY, MAX_WAITS = 10000, 5000      # bounds: past them a day's numbers are marked approximate

    def __init__(self, folder, keep_days=60):
        self.folder, self.keep = folder, keep_days
        os.makedirs(folder, mode=0o700, exist_ok=True)
        self.open_waits = {}                      # sid -> when its wait began (ms); in memory only
        self.srv = {}                             # server id -> last status seen
        self.flushed = 0.0
        self.cache = {}                            # past days: file name -> (mtime, parsed document)
        self.reset(self.today())
        self.load()

    @staticmethod
    def today(now=None):
        return time.strftime("%Y-%m-%d", time.gmtime(now if now is not None else time.time()))

    def reset(self, day):
        self.day, self.active, self.active_base = day, set(), 0
        self.waits, self.wait_n, self.silent, self.capped = [], 0, 0, False
        self.kinds = {k: 0 for k in self.KIND_KEYS}
        self.compactions = 0
        self.hist = {}                            # delivery delay histogram: bucket (10 per decade of ms) -> count

    def path(self, day):
        return os.path.join(self.folder, day + ".json")

    def load(self):                               # a restart keeps the day's counts (sessions seen before it may count twice)
        try:
            d = json.load(open(self.path(self.day), encoding="utf-8"))
            self.active_base = int(d.get("sessions_active", 0))
            self.waits = [int(x) for x in d.get("waits_for_you", {}).get("seconds", [])][:self.MAX_WAITS]
            self.wait_n = int(d.get("waits_for_you", {}).get("count", len(self.waits)))
            self.capped = bool(d.get("approximate", False))
            self.silent = int(d.get("silent_episodes", 0))
            self.compactions = int(d.get("compactions", 0))
            for k in self.KIND_KEYS:
                self.kinds[k] = int(d.get("events_by_kind", {}).get(k, 0))
            self.hist = {int(k): int(v) for k, v in d.get("delivery_ms", {}).get("hist", {}).items()}
        except Exception:
            pass

    def roll(self, now):
        day = self.today(now)
        if day != self.day:
            self.flush(force=True)
            self.reset(day)

    def record(self, ev, sid, kind, wait, t_event, t_recv):
        self.roll(t_recv / 1000)
        if len(self.active) < self.MAX_SESSIONS_DAY:
            self.active.add(sid)
        elif sid not in self.active:
            self.capped = True
        if kind in self.kinds and ev == "PreToolUse":
            self.kinds[kind] += 1
        if ev == "PreCompact":
            self.compactions += 1
        b = int(math.log10(max(1.0, t_recv - t_event)) * 10)
        self.hist[b] = self.hist.get(b, 0) + 1
        began = self.open_waits.pop(sid, None)    # a wait lasts from the notification to the session's next event
        if ev == "Notification" and wait:
            self.open_waits[sid] = began if began is not None else t_event
        elif began is not None:
            self.wait_n += 1
            if len(self.waits) < self.MAX_WAITS:
                self.waits.append(max(0, int(round((t_event - began) / 1000))))
            else:
                self.capped = True
        if len(self.open_waits) > 5000:
            self.open_waits.clear()
        self.flush()

    def server(self, sid, status):
        if status == "silent" and self.srv.get(sid) != "silent":
            self.silent += 1
        self.srv[sid] = status

    def pct(self, q):
        n = sum(self.hist.values())
        if not n:
            return None
        acc = 0
        for b in sorted(self.hist):
            acc += self.hist[b]
            if acc >= q * n:
                return int(round(10 ** ((b + 1) / 10)))
        return None

    def doc(self):
        return {"day": self.day, "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "sessions_active": self.active_base + len(self.active),
                "waits_for_you": {"count": self.wait_n, "seconds": self.waits}, "approximate": self.capped,
                "silent_episodes": self.silent, "events_by_kind": dict(self.kinds), "compactions": self.compactions,
                "delivery_ms": {"count": sum(self.hist.values()), "p50": self.pct(0.5), "p95": self.pct(0.95),
                                "hist": {str(k): v for k, v in sorted(self.hist.items())}}}

    def flush(self, force=False):
        now = time.time()
        if not force and now - self.flushed < 30:
            return
        self.flushed = now
        try:
            fd, tmp = tempfile.mkstemp(dir=self.folder, prefix=".day-", suffix=".tmp")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(self.doc(), f, ensure_ascii=False)
            os.replace(tmp, self.path(self.day))
            cut = self.today(now - self.keep * 86400)
            for name in os.listdir(self.folder):
                if name.endswith(".json") and name[:10] < cut:
                    os.remove(os.path.join(self.folder, name))
        except OSError:
            print("stats could not be written (data_dir owner or space)", flush=True)

    def days(self):                                # today from memory, past days from files read once and cached; no write here
        out, today = [], self.day + ".json"
        for name in sorted(os.listdir(self.folder))[-self.keep:]:
            if not name.endswith(".json") or len(name) != 15 or name == today:
                continue
            try:
                full = os.path.join(self.folder, name)
                mt = os.path.getmtime(full)
                if name not in self.cache or self.cache[name][0] != mt:
                    self.cache[name] = (mt, json.load(open(full, encoding="utf-8")))
                out.append(self.cache[name][1])
            except Exception:
                pass
        for name in [n for n in self.cache if n < out[0]["day"] + ".json"] if out else []:
            del self.cache[name]
        out.append(self.doc())
        return out


# ---------------------------------------------------------------- neural voices: the speech server next door
TTS_SPEEDS = (0.9, 0.95, 1.0, 1.05, 1.1)
TTS_TEXT = 160
TTS_RATE = 30                                   # new clips per minute; cached ones are free
CLIP = re.compile(r"/api/tts/([0-9a-f]{24})\.wav")
VOICE_ID = re.compile(r"[a-z0-9_-]{1,40}")


class TtsError(Exception):
    def __init__(self, code, why):
        super().__init__(why)
        self.code, self.why = code, why


class Tts:
    """Short phrases spoken by the speech server (tts/server.py) on the same host, kept as WAV clips in data_dir/tts.
    The page asks for a clip (POST /api/tts) and plays /api/tts/<clip>.wav. When the speech server does not answer, the
    page gets 503 at once for 30 seconds and speaks with the device's own voices; the text never leaves the home network."""

    def __init__(self, cfg):
        self.url = cfg["tts_url"].rstrip("/")
        self.dir = os.path.join(cfg["data_dir"], "tts") if cfg.get("data_dir") else None
        self.cap = int(float(cfg.get("tts_cache_mb", 100)) * 1024 * 1024)
        self.voices, self.voices_at, self.down_until = [], 0.0, 0.0
        self.lock = asyncio.Lock()              # one phrase at a time: the speech server makes them one by one anyway
        self.waiting = 0
        self.made = []                          # monotonic times of the clips made in the last minute

    def down(self):
        self.down_until = time.monotonic() + 30

    async def list(self):
        now = time.monotonic()
        if now < self.down_until:
            return []
        if self.voices_at and now - self.voices_at < 300:
            return self.voices
        try:
            body = await asyncio.get_running_loop().run_in_executor(None, http_get, self.url + "/voices", {}, 3)
            vs = json.loads(body).get("voices", [])
            self.voices = [{"id": v["id"], "lang": v["lang"], "sex": v.get("sex") if v.get("sex") in ("f", "m") else ""}
                           for v in vs if isinstance(v, dict) and isinstance(v.get("id"), str) and VOICE_ID.fullmatch(v["id"])
                           and v.get("lang") in ("ru", "en")][:40]
            self.voices_at = now
        except Exception:
            self.down()
            return []
        return self.voices

    def path(self, clip):
        return os.path.join(self.dir, clip + ".wav")

    async def clip(self, voice, speed, text):
        """The clip of this phrase in this voice, made now unless it is cached; raises TtsError with an HTTP code."""
        if not self.dir:
            raise TtsError(503, "no data_dir for the clips")
        key = hashlib.sha256(("%s|%.2f|%s" % (voice, speed, text)).encode()).hexdigest()[:24]
        if os.path.exists(self.path(key)):
            try:
                os.utime(self.path(key))        # the cache forgets the clips not heard for the longest time
            except OSError:
                pass
            return key
        if time.monotonic() < self.down_until:
            raise TtsError(503, "speech server down")
        ids = {v["id"] for v in await self.list()}
        if voice not in ids:
            raise TtsError(404 if ids else 503, "no such voice")
        now = time.monotonic()
        self.made = [t for t in self.made if now - t < 60]
        if len(self.made) >= TTS_RATE or self.waiting >= 4:
            raise TtsError(429, "busy")
        self.waiting += 1
        try:
            async with self.lock:
                if not os.path.exists(self.path(key)):
                    self.made.append(time.monotonic())
                    await asyncio.get_running_loop().run_in_executor(None, self.make, key, voice, speed, text)
        finally:
            self.waiting -= 1
        return key

    def make(self, key, voice, speed, text):    # in a thread: ask the speech server, keep the clip, trim the cache
        req = urllib.request.Request(self.url + "/synth", json.dumps({"voice": voice, "text": text, "speed": speed}).encode(),
                                     {"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                data = r.read(4_000_001)
        except urllib.error.HTTPError as e:
            e.close()
            if e.code == 404:
                self.voices_at = 0              # its list changed: ask again next time
                raise TtsError(404, "no such voice")
            raise TtsError(502, "speech server error")
        except (OSError, ValueError):
            self.down()
            raise TtsError(503, "speech server down")
        if len(data) > 4_000_000 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
            raise TtsError(502, "not a wav")
        os.makedirs(self.dir, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.dir, prefix=".clip-", suffix=".tmp")
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, self.path(key))
        self.trim(keep=key + ".wav")

    def trim(self, keep):
        try:
            files = [(e.stat().st_mtime, e.stat().st_size, e.path) for e in os.scandir(self.dir) if e.name.endswith(".wav") and e.name != keep]
        except OSError:
            return
        total = sum(sz for _, sz, _ in files) + os.path.getsize(os.path.join(self.dir, keep))
        for _, sz, p in sorted(files):
            if total <= self.cap:
                break
            try:
                os.remove(p)
                total -= sz
            except OSError:
                pass


def tts_request(body):
    """voice, speed (snapped to a few steps, so the cache stays small) and text of a POST /api/tts, or None."""
    try:
        d = json.loads(body)
        voice, text, speed = d["voice"], " ".join(str(d["text"]).split()), float(d.get("speed", 1.0))
    except Exception:
        return None
    if not isinstance(voice, str) or not VOICE_ID.fullmatch(voice) or not 0 < len(text) <= TTS_TEXT or not math.isfinite(speed):
        return None
    return voice, min(TTS_SPEEDS, key=lambda x: abs(x - speed)), text


def hash_password(pw, salt=None):
    """scrypt$n$r$p$salt$hash: what the config keeps instead of the page password"""
    salt = salt or os.urandom(16)
    n, r, p = SCRYPT
    return "scrypt$%d$%d$%d$%s$%s" % (n, r, p, salt.hex(), hashlib.scrypt(pw.encode(), salt=salt, n=n, r=r, p=p, dklen=32).hex())


def check_password(pw, stored):
    try:
        kind, n, r, p, salt, h = str(stored).split("$")
        if kind != "scrypt":
            return False
        want = bytes.fromhex(h)
        got = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=int(n), r=int(r), p=int(p), dklen=len(want), maxmem=64 * 1024 * 1024)
        return hmac.compare_digest(got, want)
    except Exception:
        return False

SEC_HEADERS = (
    "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n"
    "X-Frame-Options: DENY\r\nCross-Origin-Resource-Policy: same-origin\r\n"
    "Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; "
    "font-src 'self' data:; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n")


def response(code, body=b"", ctype="text/plain; charset=utf-8", extra=""):
    head = "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nConnection: close\r\n%s%s\r\n" % (
        code, STATUS.get(code, ""), ctype, len(body), SEC_HEADERS, extra)
    return head.encode() + body


MUSIC_NAME = re.compile(r"[a-z0-9-]{1,60}\.mp3")


def music_dir(office):
    return office.cfg.get("music_dir") or os.path.join(office.cfg["web_dir"], "music")


def music_list(office):
    try:
        return sorted(n for n in os.listdir(music_dir(office)) if MUSIC_NAME.fullmatch(n))[:200]
    except OSError:
        return []


def audio_file(path, rng, ctype):
    """A sound file, whole or the byte range a player asks for (Safari and TVs ask for ranges)."""
    try:
        with open(path, "rb") as f:
            data = f.read()
    except OSError:
        return response(404, b"not found")
    m = re.fullmatch(r"bytes=(\d*)-(\d*)", rng.strip())
    if not m or (not m.group(1) and not m.group(2)):
        return response(200, data, ctype, extra="Accept-Ranges: bytes\r\n")
    n = len(data)
    if m.group(1):
        a = int(m.group(1)); b = min(n - 1, int(m.group(2))) if m.group(2) else n - 1
    else:
        a = max(0, n - int(m.group(2))); b = n - 1
    if a >= n or a > b:
        return response(416, b"", extra="Content-Range: bytes */%d\r\n" % n)
    return response(206, data[a:b + 1], ctype, extra="Accept-Ranges: bytes\r\nContent-Range: bytes %d-%d/%d\r\n" % (a, b, n))


def music_file(office, name, rng):
    """One track of the playlist."""
    if not MUSIC_NAME.fullmatch(name):
        return response(404, b"not found")
    return audio_file(os.path.join(music_dir(office), name), rng, "audio/mpeg")


def page_cookie(office):
    exp = int(time.time() + COOKIE_S)
    mac = hmac.new(office.cookie_key, b"lo2:%d" % exp, hashlib.sha256).hexdigest()[:40]
    return "Set-Cookie: lo=lo2.%d.%s; Path=/; HttpOnly; SameSite=Strict; Max-Age=%d\r\n" % (exp, mac, COOKIE_S)


def cookie_ok(office, val):
    try:
        tag, exp, mac = val.split(".")
        if tag != "lo2" or int(exp) < time.time():
            return False
        good = hmac.new(office.cookie_key, b"lo2:%d" % int(exp), hashlib.sha256).hexdigest()[:40]
        return hmac.compare_digest(mac.encode(), good.encode())
    except Exception:
        return False


def cookie_token(headers):
    for part in headers.get("cookie", "").split(";"):
        k, _, v = part.strip().partition("=")
        if k == "lo":
            return v
    return ""


async def handle(office, reader, writer):
    try:
        raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 5)
        lines = raw.decode("latin-1").split("\r\n")
        method, target, _ = lines[0].split(" ", 2)
        headers = {}
        for ln in lines[1:]:
            k, sep, v = ln.partition(":")
            if sep:
                headers[k.strip().lower()] = v.strip()
        path, _, query = target.partition("?")
        page_tok, names_tok = office.tokens
        bearer = headers.get("authorization", "")[7:].strip().encode() if headers.get("authorization", "").lower().startswith("bearer ") else b""
        page_ok = office.page_open or (bool(page_tok) and (hmac.compare_digest(cookie_token(headers).encode(), page_tok)
                                                          or hmac.compare_digest(bearer, page_tok)))
        if not page_ok and office.page_mode == "password":
            page_ok = cookie_ok(office, cookie_token(headers))
        password_page = office.page_mode == "password" and path in WEB_FILES and WEB_FILES[path] not in OPTIONAL_FILES   # the sign-in page itself

        if path == "/healthz":
            writer.write(response(200, b"ok"))
        elif method == "POST" and path in ("/api/names", "/api/names/fresh"):
            source = dict(p.partition("=")[::2] for p in query.split("&") if p).get("from", "") if path.endswith("/fresh") else ""
            if not hmac.compare_digest(bearer, names_tok):
                writer.write(response(401, b"no"))
            elif source and not re.fullmatch(r"[A-Za-z0-9._-]{1,32}", source):
                writer.write(response(400, b"from: a label of letters, digits, . _ - (up to 32)"))
            elif path.endswith("/fresh") and source not in office.fresh and len(office.fresh) >= FRESH_SOURCES:
                writer.write(response(429, b"too many machines keep names here (32); a machine frees its place by posting {}"))
            else:
                n = int(headers.get("content-length", "0") or 0)
                if n > 200000:
                    writer.write(response(413, b"too large"))
                else:
                    body = await asyncio.wait_for(reader.readexactly(n), 5)
                    try:
                        count = office.set_names(body, fresh=path.endswith("/fresh"), source=source)
                        writer.write(response(200, json.dumps({"names": count}).encode(), "application/json"))
                    except OSError:
                        print("names cache could not be written (data_dir owner or space)", flush=True)
                        writer.write(response(500, b"names cache not writable"))
                    except Exception:
                        writer.write(response(400, b"bad body"))
        elif method == "POST" and path == "/api/tts":                 # a phrase for a neural voice, behind the page's door
            n = int(headers.get("content-length", "0") or 0)
            if not page_ok:
                writer.write(response(401, b"no"))
            elif not office.tts:
                writer.write(response(503, b"no speech server"))
            elif not 0 < n <= 2048:
                writer.write(response(413 if n > 2048 else 400, b"bad length"))
            else:
                req = tts_request(await asyncio.wait_for(reader.readexactly(n), 5))
                if req is None:
                    writer.write(response(400, b"bad request"))
                else:
                    try:
                        clip = await office.tts.clip(*req)
                        writer.write(response(200, json.dumps({"clip": clip}).encode(), "application/json"))
                    except TtsError as e:
                        writer.write(response(e.code, e.why.encode()))
                    except OSError:
                        writer.write(response(500, b"clip not writable"))
        elif method == "POST" and path == "/api/login" and office.page_mode == "password":
            n = int(headers.get("content-length", "0") or 0)
            body = await asyncio.wait_for(reader.readexactly(n), 5) if 0 < n <= 4096 else b""
            try:
                pw = json.loads(body or b"{}").get("password", "")
            except Exception:
                pw = ""
            if not isinstance(pw, str) or not 0 < len(pw) <= 256:
                writer.write(response(400, b"no password"))              # nothing was tried: nothing is counted
            else:
                # counted before it runs; after ten wrong tries in ten minutes each one waits, longer the more there were
                # (3 s, then doubling every three, up to a minute); the wait is outside any lock, one scrypt check runs
                # at a time, and more than four tries at the door at once get "busy" at once instead of a queue
                office.login_waiting += 1
                try:
                    if office.login_waiting > 4:
                        writer.write(response(429, b"busy"))
                    else:
                        now = time.monotonic()
                        office.login_fails = [x for x in office.login_fails if now - x < 600]
                        n = len(office.login_fails)
                        office.login_fails.append(now)
                        if n >= 10:
                            await asyncio.sleep(min(60.0, 3.0 * 2 ** ((n - 10) // 3)))
                        async with office.login_lock:
                            ok = await asyncio.get_running_loop().run_in_executor(None, check_password, pw, office.cfg["page_password_hash"])
                        if ok:
                            if now in office.login_fails:
                                office.login_fails.remove(now)
                        else:
                            await asyncio.sleep(0.5)
                        writer.write(response(204, b"", extra=page_cookie(office)) if ok else response(401, b"no"))
                finally:
                    office.login_waiting -= 1
        elif method != "GET":
            writer.write(response(405, b"no"))
        elif path == "/" and "t=" in query and (office.page_open or not page_tok):
            writer.write(response(302, b"", extra="Location: /\r\n"))   # an old link with ?t= still lands on the page; no cookie
        elif path == "/" and "t=" in query:
            tok = dict(p.partition("=")[::2] for p in query.split("&")).get("t", "")
            if hmac.compare_digest(tok.encode(), page_tok):
                cookie = "Set-Cookie: lo=%s; Path=/; HttpOnly; SameSite=Strict; Max-Age=7776000\r\nLocation: /\r\n" % tok
                writer.write(response(302, b"", extra=cookie))
            else:
                writer.write(response(401, b"no"))
        elif not page_ok and not password_page:
            writer.write(response(401, b"sign in on the page" if office.page_mode == "password" else b"open the address with ?t=<token> once"))
        elif path == "/api/stats":
            body = json.dumps({"days": office.stats.days() if office.stats else []}, ensure_ascii=False).encode()
            writer.write(response(200, body, "application/json"))
        elif path == "/api/state":
            writer.write(response(200, json.dumps(office.snapshot(), ensure_ascii=False).encode(), "application/json"))
        elif path == "/api/stream":
            writer.write(("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: keep-alive\r\n" + SEC_HEADERS + "\r\n").encode())
            ev = asyncio.Event()
            office.waiters.add(ev)
            try:
                while True:
                    writer.write(b"data: " + json.dumps(office.snapshot(), ensure_ascii=False).encode() + b"\n\n")
                    await writer.drain()
                    ev.clear()
                    try:
                        await asyncio.wait_for(ev.wait(), 5)
                        await asyncio.sleep(0.25)       # coalesce bursts
                    except asyncio.TimeoutError:
                        pass
            finally:
                office.waiters.discard(ev)
        elif path == "/api/tts/voices":
            body = json.dumps({"voices": await office.tts.list() if office.tts else []}).encode()
            writer.write(response(200, body, "application/json"))
        elif CLIP.fullmatch(path):
            writer.write(audio_file(office.tts.path(CLIP.fullmatch(path).group(1)), headers.get("range", ""), "audio/wav")
                         if office.tts and office.tts.dir else response(404, b"not found"))
        elif path == "/music/list.json":                    # the playlist: whatever tracks lie in music_dir (licensed, never in git)
            writer.write(response(200, json.dumps(music_list(office)).encode(), "application/json"))
        elif path.startswith("/music/"):
            writer.write(music_file(office, path[7:], headers.get("range", "")))
        elif path in WEB_FILES:
            name = WEB_FILES[path]
            if name in OPTIONAL_FILES and not os.path.exists(os.path.join(office.cfg["web_dir"], name)):
                writer.write(response(404, b"not found"))   # the page falls back to the free art
                await writer.drain()
                return
            renew = page_cookie(office) if path == "/" and page_ok and office.page_mode == "password" else ""   # every visit renews the 90 days
            with open(os.path.join(office.cfg["web_dir"], name), "rb") as f:
                writer.write(response(200, f.read(), MIME[os.path.splitext(name)[1]], extra=renew))
        else:
            writer.write(response(404, b"not found"))
        await writer.drain()
    except FileNotFoundError:
        print("page file not found under web_dir; check web_dir in the config", flush=True)
        try:
            writer.write(response(404, b"page files are missing on the server"))
            await writer.drain()
        except Exception:
            pass
    except (asyncio.TimeoutError, asyncio.IncompleteReadError, ConnectionError, ValueError, UnicodeDecodeError):
        pass
    except Exception:
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


# ---------------------------------------------------------------- read-only polls
def http_get(url, headers, timeout=5):
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(2_000_000)


def parse_kuma(text):
    out = {}
    for m in re.finditer(r'^monitor_status\{([^}]*)\}\s+(\d+)', text, re.M):
        nm = re.search(r'monitor_name="((?:[^"\\]|\\.)*)"', m.group(1))
        if nm:
            out[nm.group(1)] = int(m.group(2))     # 1 up, 0 down, 2 pending, 3 maintenance
    return out


async def poll_loop(office):
    import base64
    loop = asyncio.get_running_loop()
    cfg = office.cfg
    fails = {"kuma": 0, "hc": 0}
    while True:
        kuma, hc = {}, {}
        k = cfg.get("kuma")
        if k:
            try:
                auth = base64.b64encode((":" + k["api_key"]).encode()).decode()
                text = await loop.run_in_executor(None, http_get, k["url"].rstrip("/") + "/metrics", {"Authorization": "Basic " + auth})
                kuma, fails["kuma"] = parse_kuma(text.decode("utf-8", "replace")), 0
            except Exception:
                fails["kuma"] += 1
        h = cfg.get("healthchecks")
        if h:
            try:
                body = await loop.run_in_executor(None, http_get, h["url"].rstrip("/") + "/api/v3/checks/", {"X-Api-Key": h["api_key"]})
                hc, fails["hc"] = {c["name"]: c for c in json.loads(body)["checks"]}, 0
            except Exception:
                fails["hc"] += 1
        for sv in cfg.get("servers", []):
            states, since = [], None
            if sv.get("kuma_monitor") in kuma:
                v = kuma[sv["kuma_monitor"]]
                states.append("down" if v == 0 else "up" if v in (1, 3) else "pending")
            c = hc.get(sv.get("hc_check"))
            if c:
                st = c.get("status")
                states.append("down" if st == "down" else "up" if st in ("up", "grace", "started") else "pending")
                if st == "down" and c.get("last_ping"):
                    d = parse_hc_time(c["last_ping"])
                    since = d if d else None
            if "down" in states:
                office.set_server_status(sv["id"], "down", since)
            elif "up" in states:
                office.set_server_status(sv["id"], "up")
            elif not states and fails["kuma"] + fails["hc"] >= 3:
                office.set_server_status(sv["id"], "unknown")
        await asyncio.sleep(cfg["poll_seconds"])


def parse_hc_time(s):
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000
    except Exception:
        return None


async def heartbeat(office):
    while True:
        await asyncio.sleep(60)
        office.snapshot()
        if office.stats:
            office.stats.roll(time.time())
            office.stats.flush()
        print("accepted=%d drops=%s sessions=%d hosts_evicted=%d evicted_failures=%s hosts=%s" % (
            office.accepted, json.dumps(office.drops), len(office.sessions), office.hosts_evicted,
            json.dumps(office.evicted_failures), json.dumps(office.host_report(time.time()))), flush=True)


# ---------------------------------------------------------------- main
# the page files: next to this script in the image (/app/web), one level up in the repository (web/)
WEB_DEFAULT = os.path.join(HERE, "web") if os.path.isdir(os.path.join(HERE, "web")) else os.path.join(os.path.dirname(HERE), "web")
DEFAULTS = {"bind": "127.0.0.1", "udp_port": 9998, "http_port": 8080, "session_ttl_min": 45, "silent_after_min": 180,
            "poll_seconds": 30, "servers": [], "web_dir": WEB_DEFAULT, "page_auth": "token", "open_max_h": 24}


async def serve(cfg, ready=None):
    office = Office(cfg)
    loop = asyncio.get_running_loop()
    udp, _ = await loop.create_datagram_endpoint(lambda: Udp(office), local_addr=(cfg["bind"], cfg["udp_port"]))
    srv = await asyncio.start_server(lambda r, w: handle(office, r, w), cfg["bind"], cfg["http_port"], limit=65536)
    ports = (udp.get_extra_info("sockname")[1], srv.sockets[0].getsockname()[1])
    print("live-office listening udp=%d http=%d" % ports, flush=True)
    if office.page_open:
        print("page_auth none: the page needs no token; only the network in front limits who sees it", flush=True)
    tasks = [asyncio.create_task(heartbeat(office))]
    if cfg.get("kuma") or cfg.get("healthchecks"):
        tasks.append(asyncio.create_task(poll_loop(office)))
    if ready is not None:
        ready(office, ports)
    async with srv:
        await srv.serve_forever()


def load_config(path):
    cfg = dict(DEFAULTS)
    cfg.update(json.load(open(path, encoding="utf-8")))
    if cfg["page_auth"] not in ("token", "none", "password"):
        sys.exit('config: page_auth must be "token", "password" or "none"')
    if cfg["page_auth"] == "password" and not str(cfg.get("page_password_hash", "")).startswith("scrypt$"):
        sys.exit('config: page_auth "password" needs page_password_hash (run: server.py --set-password --config <file>)')
    if cfg["page_auth"] == "password" and cfg.get("page_token") and len(str(cfg["page_token"])) < 16:
        sys.exit("config: page_token must be at least 16 characters")
    if cfg.get("tts_url") and not re.fullmatch(r"https?://[^\s/]+(/\S*)?", str(cfg["tts_url"])):
        sys.exit("config: tts_url must be an http(s) address, like http://live-office-tts:5002")
    for k in ("secret", "names_token") + (("page_token",) if cfg["page_auth"] == "token" else ()):
        if len(str(cfg.get(k, ""))) < 16:
            sys.exit("config: %s must be at least 16 characters" % k)
    return cfg


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--set-password", action="store_true",
                    help="ask for the page password (twice, not shown), keep only its scrypt hash in the config, switch page_auth to password")
    a = ap.parse_args()
    if a.set_password:
        import getpass
        pw, again = getpass.getpass("page password: "), getpass.getpass("once more: ")
        if pw != again or len(pw) < 10:
            sys.exit("the two differ or it is shorter than 10 characters; nothing changed")
        raw = json.load(open(a.config, encoding="utf-8"))
        raw["page_auth"], raw["page_password_hash"] = "password", hash_password(pw)
        import tempfile
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(os.path.abspath(a.config)), prefix=".config-", suffix=".tmp")   # 0600 from the start
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(raw, f, ensure_ascii=False, indent=2)
        os.replace(tmp, a.config)
        print("page password set (only its hash is in the config); restart the service")
        sys.exit(0)
    try:
        asyncio.run(serve(load_config(a.config)))
    except KeyboardInterrupt:
        pass
