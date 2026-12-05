#!/usr/bin/env python3
"""Service tests (stdlib only): python3 tests/test_service.py

Starts service/server.py on free ports with a throwaway config and drives it over UDP and HTTP,
including through the real hook script (end to end) and mock Uptime Kuma / Healthchecks servers.
"""
import hashlib
import hmac
import http.server
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(ROOT, "service", "server.py")
HOOK = os.path.join(ROOT, "hook", "live_office_hook.py")
SECRET = "test-secret-0123456789abcdef"
PAGE = "page-token-0123456789"
NAMES = "names-token-0123456789"
PASSWORD = "уютный офис 7"
_SALT = b"0123456789abcdef"
HASH = "scrypt$16384$8$1$%s$%s" % (_SALT.hex(), hashlib.scrypt(PASSWORD.encode(), salt=_SALT, n=16384, r=8, p=1, dklen=32).hex())
HOST9_SECRET = "host-nine-secret-0123456789ab"
SID = hashlib.sha256(b"local_abc").hexdigest()[:16]


def signed(secret, **kw):
    t = kw.pop("t", None)
    if t is None:
        now = time.time()
        t = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(now)) + ".%03dZ" % int((now % 1) * 1000)
    e = {"v": 1, "t": t, "host": "h1", "sid": SID, "proj": "0" * 16, "ev": "Stop", "kind": None, "wait": None}
    e.update(kw)
    payload = json.dumps(e, separators=(",", ":")).encode()
    return payload + b"\n" + hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest().encode()


class Mock(http.server.BaseHTTPRequestHandler):
    kuma_body = ""
    hc_body = "{}"

    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path.startswith("/metrics"):
            body, ctype = self.kuma_body.encode(), "text/plain"
            assert self.headers.get("Authorization", "").startswith("Basic ")
        elif self.path.startswith("/api/v3/checks"):
            assert self.headers.get("X-Api-Key") == "hc-key"
            body, ctype = self.hc_body.encode(), "application/json"
        else:
            self.send_response(404); self.end_headers(); return
        self.send_response(200); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body))); self.end_headers()
        self.wfile.write(body)


class ServiceCase(unittest.TestCase):
    extra = {}

    @classmethod
    def setUpClass(cls):
        cls.mock = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Mock)
        threading.Thread(target=cls.mock.serve_forever, daemon=True).start()
        base = "http://127.0.0.1:%d" % cls.mock.server_address[1]
        cls.dir = tempfile.mkdtemp(prefix="lo-svc-")
        cfg = {"bind": "127.0.0.1", "udp_port": 0, "http_port": 0, "secret": SECRET, "page_token": PAGE, "names_token": NAMES,
               "session_ttl_min": 45, "silent_after_min": 0.002, "poll_seconds": 1, "data_dir": cls.dir,
               "kuma": {"url": base, "api_key": "k"}, "healthchecks": {"url": base, "api_key": "hc-key"},
               "web_dir": os.path.join(ROOT, "web"), "host_secrets": {"h9": HOST9_SECRET},
               "servers": [{"id": "a", "label": "Сервер", "host": "h1", "expect_events": True, "kuma_monitor": "mon-a", "hc_check": "chk-a"},
                           {"id": "b", "label": "Сервер", "kuma_monitor": "mon-b"},
                           {"id": "c", "label": "GPU-станция", "hc_check": "chk-c"}]}
        cfg.update(cls.extra)
        cls.cfg_path = os.path.join(cls.dir, "config.json")
        json.dump(cfg, open(cls.cfg_path, "w"))
        Mock.kuma_body = 'monitor_status{monitor_name="mon-a",monitor_type="http"} 1\nmonitor_status{monitor_name="mon-b",monitor_type="ping"} 0\n'
        Mock.hc_body = json.dumps({"checks": [{"name": "chk-a", "status": "up"}, {"name": "chk-c", "status": "down", "last_ping": "2026-11-24T10:00:00+00:00"}]})
        cls.proc = subprocess.Popen([sys.executable, SERVER, "--config", cls.cfg_path], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        line = cls.proc.stdout.readline()
        m = re.search(r"udp=(\d+) http=(\d+)", line)
        assert m, line
        cls.udp, cls.http = int(m.group(1)), int(m.group(2))
        cls.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(5)
        cls.mock.shutdown()
        cls.sock.close()

    # helpers
    def send(self, datagram):
        self.sock.sendto(datagram, ("127.0.0.1", self.udp))
        time.sleep(0.08)

    def event(self, **kw):
        self.send(signed(SECRET, **kw))

    def get(self, path, token=True, headers=None):
        h = dict(headers or {})
        if token:
            h["Cookie"] = "lo=" + PAGE
        req = urllib.request.Request("http://127.0.0.1:%d%s" % (self.http, path), headers=h)
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, r.read(), r.headers
        except urllib.error.HTTPError as e:
            return e.code, e.read(), e.headers

    def state(self):
        code, body, _ = self.get("/api/state")
        self.assertEqual(code, 200)
        return json.loads(body)

    def person(self, sid=SID):
        return next((p for p in self.state()["people"] if p["id"] == sid), None)


class IngestTests(ServiceCase):
    def test_1_state_machine(self):
        self.event(ev="SessionStart")
        self.assertEqual(self.person()["state"], "idle")
        self.event(ev="UserPromptSubmit")
        self.assertEqual(self.person()["state"], "think")
        self.event(ev="PreToolUse", kind="edit")
        p = self.person()
        self.assertEqual((p["state"], p["action"]), ("work", "edit"))
        self.event(ev="Notification", wait="permission")
        p = self.person()
        self.assertEqual((p["state"], p["wait"], p["action"]), ("wait", "permission", None))
        self.event(ev="PostToolUse", kind="edit")
        self.assertEqual(self.person()["state"], "work")
        self.event(ev="SubagentStart")
        self.event(ev="SubagentStart")
        self.event(ev="SubagentStop")
        self.assertEqual(self.person()["helpers"], 1)
        time.sleep(3.2)                       # tool ended and nothing since: the model is thinking
        self.assertEqual(self.person()["state"], "think")
        self.event(ev="Stop")
        p = self.person()
        self.assertEqual((p["state"], p["helpers"]), ("idle", 0))
        self.event(ev="Notification", wait="input")
        self.assertEqual(self.person()["wait"], "input")
        self.event(ev="SessionEnd")
        self.assertEqual(self.person()["state"], "away")

    def test_2_bad_datagrams_are_dropped_and_counted(self):
        other = "f" * 16
        before = self.state()["stats"]["drops"]
        self.send(signed("wrong-secret-0123456789abcdef", sid=other))
        self.send(signed(SECRET, sid=other, t="2020-01-01T00:00:00.000Z"))
        self.send(b"not json\nabc")
        self.send(b"no newline at all")
        self.send(signed(SECRET, sid=other, ev="Bogus"))
        self.send(signed(SECRET, sid=other, kind="rm -rf"))
        self.send(signed(SECRET, sid="short"))
        self.send(signed(SECRET, sid=other, host="bad host!"))
        good = signed(SECRET, sid=other, ev="Stop")
        self.send(good)
        self.send(good)                       # replay of the same datagram
        after = self.state()["stats"]["drops"]
        self.assertEqual(after["bad_mac"] - before["bad_mac"], 2)        # wrong secret, and "not json" with a made-up MAC
        self.assertEqual(after["stale"] - before["stale"], 1)
        self.assertEqual(after["replay"] - before["replay"], 1)
        self.assertGreaterEqual(after["malformed"] - before["malformed"], 5)
        self.assertIsNotNone(self.person(other))   # the one good, first copy counted

    def test_2b_per_host_secret_is_bound_to_its_label(self):
        sid = "9" * 16
        before = self.state()["stats"]["drops"]["bad_mac"]
        self.send(signed(HOST9_SECRET, sid=sid, host="h9"))
        self.assertIsNotNone(self.person(sid))                       # h9 with its own secret: accepted
        self.send(signed(HOST9_SECRET, sid="8" * 16, host="h1"))     # the same secret claiming another host: refused
        self.assertIsNone(self.person("8" * 16))
        self.assertEqual(self.state()["stats"]["drops"]["bad_mac"] - before, 1)

    def test_2c_replay_cannot_dodge_the_cache_with_whitespace(self):
        sid = "7" * 16
        good = signed(SECRET, sid=sid, ev="Stop")
        before = self.state()["stats"]["drops"]["replay"]
        self.send(good)
        self.send(good + b" ")
        self.send(good + b"\t ")
        self.assertEqual(self.state()["stats"]["drops"]["replay"] - before, 2)

    def test_3_oversize_datagram_is_dropped(self):
        before = self.state()["stats"]["drops"]["malformed"]
        self.send(b"x" * 900)
        self.assertEqual(self.state()["stats"]["drops"]["malformed"] - before, 1)

    def test_4_end_to_end_through_the_real_hook(self):
        conf = os.path.join(self.dir, "hook.conf")
        with open(conf, "w") as f:
            f.write("host=h2\naddr=127.0.0.1\nport=%d\nsecret=%s\n" % (self.udp, SECRET))
        os.chmod(conf, 0o600)
        env = {"PATH": os.environ.get("PATH", ""), "HOME": self.dir, "LIVE_OFFICE_CONFIG": conf,
               "CLAUDE_CODE_HOST_SESSION_ID": "local_e2e"}
        raw = json.dumps({"session_id": "x", "cwd": "/secret/place", "hook_event_name": "PreToolUse", "tool_name": "Bash",
                          "tool_input": {"command": "echo SECRET-COMMAND"}}).encode()
        p = subprocess.run([sys.executable, "-I", "-S", HOOK], input=raw, capture_output=True, env=env)
        self.assertEqual((p.returncode, p.stdout, p.stderr), (0, b"", b""))
        time.sleep(0.15)
        sid = hashlib.sha256(b"local_e2e").hexdigest()[:16]
        person = self.person(sid)
        self.assertEqual((person["state"], person["action"], person["zone"], person["name"]), ("work", "run", "personal", ""))
        self.assertNotIn(b"SECRET-COMMAND", json.dumps(self.state()).encode())
        self.assertNotIn(b"/secret/place", json.dumps(self.state()).encode())


class HttpTests(ServiceCase):
    def test_auth(self):
        self.assertEqual(self.get("/healthz", token=False)[:2], (200, b"ok"))
        for path in ("/", "/api/state", "/api/stream", "/office.js", "/live.js", "/assets.js"):
            self.assertEqual(self.get(path, token=False)[0], 401, path)
        self.assertEqual(self.get("/api/state", token=False, headers={"Authorization": "Bearer " + PAGE})[0], 200)
        self.assertEqual(self.get("/api/state", token=False, headers={"Authorization": "Bearer wrong"})[0], 401)
        self.assertEqual(self.get("/api/state", token=False, headers={"Cookie": "lo=wrong"})[0], 401)

    def test_licensed_art_is_optional_and_behind_the_token(self):
        self.assertEqual(self.get("/assets-limezu.js", token=False)[0], 401)
        code, body, _ = self.get("/assets-limezu.js")
        if os.path.exists(os.path.join(ROOT, "web", "assets-limezu.js")):
            self.assertEqual(code, 200)
            self.assertTrue(body.startswith(b"/* generated by tools/build_limezu.sh"))
        else:
            self.assertEqual(code, 404)                    # a quiet miss: the page falls back to the free art
        page = self.get("/")[1]
        self.assertIn(b'src="assets-limezu.js"', page)
        self.assertLess(page.index(b'src="assets.js"'), page.index(b'src="assets-limezu.js"'))   # the free art first, from its own file (the CSP blocks inline scripts); the licensed one overrides it

    def test_token_link_sets_a_cookie_and_the_page_loads(self):
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **k):
                return None
        op = urllib.request.build_opener(NoRedirect)
        try:
            op.open("http://127.0.0.1:%d/?t=%s" % (self.http, PAGE), timeout=5)
            self.fail("expected a redirect")
        except urllib.error.HTTPError as e:
            self.assertEqual(e.code, 302)
            cookie = e.headers["Set-Cookie"]
            self.assertIn("HttpOnly", cookie)
            self.assertIn("SameSite=Strict", cookie)
        self.assertEqual(self.get("/?t=nope", token=False)[0], 401)
        code, body, headers = self.get("/")
        self.assertEqual(code, 200)
        self.assertIn(b"<canvas", body)
        self.assertIn("default-src 'none'", headers["Content-Security-Policy"])
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(self.get("/nothing")[0], 404)
        self.assertEqual(self.get("/../service/server.py")[0], 404)

    def test_names_join_and_privacy(self):
        sid = hashlib.sha256(b"local_named").hexdigest()[:16]
        sid2 = hashlib.sha256(b"local_private").hexdigest()[:16]
        sid3 = hashlib.sha256(b"local_personal").hexdigest()[:16]
        self.event(sid=sid, ev="PreToolUse", kind="read")
        self.event(sid=sid2, ev="PreToolUse", kind="read")
        self.event(sid=sid3, ev="PreToolUse", kind="read")
        names = {sid: {"name": "Флагман: прогон", "goal": "flagship", "now": "Сверяю цифры", "needs_him": "", "state": "working"},
                 sid2: {"name": "Личное дело", "goal": "family", "now": "секрет", "needs_him": "x", "state": "working"},
                 sid3: {"name": "Разбор почты", "goal": "personal", "now": "тайна", "needs_him": "y", "state": "working"},
                 "nothex": {"name": "bad"}}
        body = json.dumps(names).encode()
        req = lambda tok: urllib.request.Request("http://127.0.0.1:%d/api/names" % self.http, body, {"Authorization": "Bearer " + tok})
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(req(PAGE), timeout=5)       # the page token is not the names token
        self.assertEqual(cm.exception.code, 401)
        with urllib.request.urlopen(req(NAMES), timeout=5) as r:
            self.assertEqual(json.loads(r.read())["names"], 3)
        a, b = self.person(sid), self.person(sid2)
        self.assertEqual((a["name"], a["zone"], a["now"]), ("Флагман: прогон", "flagship", "Сверяю цифры"))
        self.assertEqual((b["name"], b["zone"], b["now"], b["note"]), ("", "personal", "", ""))   # not a portfolio goal: stays anonymous
        self.assertIn(a["where"], ("Сервер", "Mac"))              # where it runs, by the titles the page already shows
        c = self.person(sid3)                                    # "personal" from the hub passed its boundary check: the name shows, nothing else
        self.assertEqual((c["name"], c["zone"], c["now"], c["note"]), ("Разбор почты", "personal", "", ""))
        self.assertTrue(os.path.exists(os.path.join(self.dir, "names.json")))
        snap = json.dumps(self.state(), ensure_ascii=False)
        for leak in ("Личное дело", "секрет", "тайна", "h1", "h2"):
            self.assertNotIn(leak, snap)

    def test_names_body_limits(self):
        req = urllib.request.Request("http://127.0.0.1:%d/api/names" % self.http, b"{not json", {"Authorization": "Bearer " + NAMES})
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(cm.exception.code, 400)
        req = urllib.request.Request("http://127.0.0.1:%d/api/names" % self.http, b"x" * 300000, {"Authorization": "Bearer " + NAMES})
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(cm.exception.code, 413)

    def test_stream_pushes_changes(self):
        sid = hashlib.sha256(b"local_stream").hexdigest()[:16]
        s = socket.create_connection(("127.0.0.1", self.http), timeout=6)
        s.sendall(("GET /api/stream HTTP/1.1\r\nHost: x\r\nCookie: lo=%s\r\n\r\n" % PAGE).encode())
        buf = b""
        while b"\n\n" not in buf.split(b"\r\n\r\n", 1)[-1]:
            buf += s.recv(65536)
        self.assertIn(b"text/event-stream", buf)
        self.event(sid=sid, ev="PreToolUse", kind="browser")
        deadline, seen = time.time() + 4, False
        while time.time() < deadline and not seen:
            buf += s.recv(65536)
            seen = (sid.encode() in buf and b'"action": "browser"' in buf)
        s.close()
        self.assertTrue(seen)


class ServerStatusTests(ServiceCase):
    def test_kuma_and_healthchecks_status_and_silent(self):
        self.event(host="h1", ev="Stop")                 # h1 last spoke now; silent_after is ~0.1 s
        deadline = time.time() + 6
        servers = {}
        while time.time() < deadline:
            servers = {s["id"]: s for s in self.state()["servers"]}
            if servers["b"]["status"] == "down" and servers["c"]["status"] == "down" and servers["a"]["status"] in ("up", "silent"):
                break
            time.sleep(0.4)
        self.assertEqual(servers["b"]["status"], "down")
        self.assertEqual(servers["c"]["status"], "down")
        self.assertEqual(servers["c"]["since"], 1795514400000)     # Healthchecks last_ping, 2026-11-24T10:00:00Z in ms
        time.sleep(0.5)
        servers = {s["id"]: s for s in self.state()["servers"]}
        self.assertEqual(servers["a"]["status"], "silent")         # monitoring says up, hooks have gone quiet
        self.assertEqual(servers["a"]["label"], "Сервер")
        self.assertNotIn("h1", json.dumps(self.state()))
        self.event(host="h1", ev="Stop")
        self.assertEqual({s["id"]: s for s in self.state()["servers"]}["a"]["status"], "up")

    def test_silent_only_while_a_session_is_open_there(self):
        # every session on h1 ended: nobody works there, so monitoring's "up" stands however long the host is quiet
        self.event(host="h1", ev="SessionEnd")
        other = hashlib.sha256(b"local_on_h1").hexdigest()[:16]
        self.event(host="h1", sid=other, ev="SessionEnd")
        time.sleep(0.6)
        self.assertEqual({s["id"]: s for s in self.state()["servers"]}["a"]["status"], "up")
        # a session starts there and goes quiet past silent_after: silent, since its last event
        self.event(host="h1", sid=other, ev="SessionStart")
        time.sleep(0.6)
        a = {s["id"]: s for s in self.state()["servers"]}["a"]
        self.assertEqual(a["status"], "silent")
        # it ends: up again at once
        self.event(host="h1", sid=other, ev="SessionEnd")
        self.assertEqual({s["id"]: s for s in self.state()["servers"]}["a"]["status"], "up")


class FreshNamesTests(ServiceCase):
    """Titles from the Mac within a minute (tools/fresh_names.py): a layer under the map's names that a map round never wipes."""

    def post(self, path, names, tok=NAMES):
        req = urllib.request.Request("http://127.0.0.1:%d%s" % (self.http, path), json.dumps(names).encode(), {"Authorization": "Bearer " + tok})
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.loads(r.read())["names"]

    def test_fresh_titles_under_the_map(self):
        a, b, c = (hashlib.sha256(x).hexdigest()[:16] for x in (b"local_map", b"local_new", b"local_none"))
        for sid in (a, b, c):
            self.event(sid=sid, ev="PreToolUse", kind="edit")
        self.post("/api/names", {a: {"name": "Флагман: прогон", "goal": "flagship", "now": "Сверяю цифры"}})
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self.post("/api/names/fresh", {b: {"name": "x"}}, tok=PAGE)
        self.assertEqual(cm.exception.code, 401)
        n = self.post("/api/names/fresh", {a: {"name": "Заголовок с Mac"}, b: {"name": "Новая сессия", "name_en": "New session",
                                                                             "goal": "flagship", "now": "подложенная строка"}, c: {"name": ""}})
        self.assertEqual(n, 3)
        pa, pb, pc = self.person(a), self.person(b), self.person(c)
        self.assertEqual((pa["name"], pa["zone"], pa["now"]), ("Флагман: прогон", "flagship", "Сверяю цифры"))   # the map wins
        self.assertEqual((pb["name"], pb["name_en"], pb["zone"], pb["now"]), ("Новая сессия", "New session", "personal", ""))   # a name only
        self.assertEqual(pc["name"], "")
        self.assertTrue(os.path.exists(os.path.join(self.dir, "names-fresh.json")))
        self.post("/api/names", {a: {"name": "Флагман: прогон", "goal": "flagship"}})   # a map round without the new session
        self.assertEqual(self.person(b)["name"], "Новая сессия")
        self.post("/api/names/fresh", {})                                                # the Mac no longer lists it
        self.assertEqual(self.person(b)["name"], "")
        # the map row's date travels with its line, as a date only; a personal row and a fresh name carry none
        self.post("/api/names", {a: {"name": "Флагман", "goal": "flagship", "now": "x", "updated": "2026-11-24"},
                                 b: {"name": "Личная", "goal": "personal", "updated": "2026-11-24"}, c: {"name": "Флот", "goal": "fleet", "updated": "24.11 <b>"}})
        self.assertEqual((self.person(a)["updated"], self.person(b)["updated"], self.person(c)["updated"]), ("2026-11-24", "", ""))
        self.assertNotIn("подложенная строка", json.dumps(self.state(), ensure_ascii=False))

    def test_steps_from_the_mac(self):
        a, b = (hashlib.sha256(x).hexdigest()[:16] for x in (b"local_steps_map", b"local_steps_new"))
        for sid in (a, b):
            self.event(sid=sid, ev="PreToolUse", kind="edit")
        self.post("/api/names", {a: {"name": "Живой офис", "goal": "content"}})
        self.post("/api/names/fresh", {a: {"name": "x", "doing": "  Фразы:   кто что делает " + "я" * 200, "next": "Тесты"},
                                       b: {"name": "Новая", "doing": "Личный шаг", "next": "ещё"}})
        pa, pb = self.person(a), self.person(b)
        self.assertEqual(pa["doing"][:24], "Фразы: кто что делает яя")                     # tidied and cut at 120
        self.assertEqual((len(pa["doing"]), pa["next"]), (120, "Тесты"))
        self.assertEqual((pb["doing"], pb["next"]), ("", ""))                               # no portfolio row: no step on the screen
        with open(os.path.join(self.dir, "names-fresh.json"), encoding="utf-8") as f:
            self.assertNotIn("Фразы", f.read())                                             # memory only, never written
        self.post("/api/names/fresh", {a: {"name": "x"}})                                   # the Mac stopped saying it
        self.assertEqual(self.person(a)["doing"], "")

    def test_each_machine_keeps_its_own_layer(self):
        a, b = (hashlib.sha256(x).hexdigest()[:16] for x in (b"made-up-laptop-session", b"made-up-desk-session"))
        for sid in (a, b):
            self.event(sid=sid, ev="PreToolUse", kind="edit")
        self.assertEqual(self.post("/api/names/fresh?from=laptop", {a: {"name": "Laptop work"}}), 1)
        self.assertEqual(self.post("/api/names/fresh?from=desk", {b: {"name": "Desk work"}}), 1)
        self.assertEqual((self.person(a)["name"], self.person(b)["name"]), ("Laptop work", "Desk work"))   # one never wipes the other
        with open(os.path.join(self.dir, "names-fresh.json"), encoding="utf-8") as f:
            saved = json.load(f)
        self.assertEqual((saved["v"], saved["by"]["laptop"][a]["name"], saved["by"]["desk"][b]["name"]), (2, "Laptop work", "Desk work"))
        for bad in ("my%20laptop", "x" * 33, "a/b"):
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self.post("/api/names/fresh?from=" + bad, {a: {"name": "x"}})
            self.assertEqual(cm.exception.code, 400)
        self.post("/api/names/fresh?from=laptop", {})                                       # names turned off on the laptop
        self.assertEqual((self.person(a)["name"], self.person(b)["name"]), ("", "Desk work"))
        self.post("/api/names/fresh?from=desk", {})
        with open(os.path.join(self.dir, "names-fresh.json"), encoding="utf-8") as f:
            self.assertNotIn("laptop", json.load(f)["by"])



class RateTests(unittest.TestCase):
    """Called on the Office object directly, so the source address can be chosen."""

    def setUp(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("lo_server", SERVER)
        self.mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.mod)
        cfg = dict(self.mod.DEFAULTS, secret=SECRET, page_token=PAGE, names_token=NAMES)
        self.office = self.mod.Office(cfg)

    def test_flood_is_capped_and_recovers(self):
        for i in range(6000):
            self.office.ingest(b"junk %d\nabcdef" % i, "192.0.2.66")
        self.assertGreater(self.office.drops["rate"], 3000)           # the CPU spent on checking is capped
        time.sleep(0.4)                                               # the budget refills (2000 checks a second)
        ok = sum(self.office.ingest(signed(SECRET, sid="%016x" % (i + 1), ev="Stop"), "192.0.2.7") for i in range(60))
        self.assertEqual(ok, 60)

    def test_a_forged_source_address_cannot_lock_a_real_host_out(self):
        for i in range(500):                                          # junk that claims to come from the real host's address
            self.office.ingest(b"junk %d\nabcdef" % i, "192.0.2.7")
        self.assertEqual(self.office.drops["rate"], 0)
        self.assertTrue(self.office.ingest(signed(SECRET, sid="1" * 16, ev="Stop"), "192.0.2.7"))

    def test_per_host_counts_for_the_log_line(self):
        o = self.office
        o.host_secrets = {"h9": HOST9_SECRET.encode()}
        self.assertTrue(o.ingest(signed(SECRET, host="vm", sid="a" * 16, ev="PreToolUse", kind="run"), "192.0.2.7"))
        self.assertTrue(o.ingest(signed(SECRET, host="vm", sid="a" * 16, ev="Stop"), "192.0.2.7"))
        old = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() - 3600))
        self.assertFalse(o.ingest(signed(SECRET, host="vm", t=old), "192.0.2.7"))             # clock skew, attributed to the host
        dup = signed(SECRET, host="vm", sid="b" * 16, ev="Stop")
        self.assertTrue(o.ingest(dup, "192.0.2.7"))
        self.assertFalse(o.ingest(dup, "192.0.2.7"))                                          # replay
        self.assertFalse(o.ingest(signed(HOST9_SECRET, host="other"), "192.0.2.7"))           # a host secret used for another label
        self.assertFalse(o.ingest(signed("x" * 20, host="vm"), "192.0.2.7"))                  # bad signature: no host to blame
        rep = o.host_report(time.time())
        self.assertEqual({k: rep["vm"][k] for k in ("accepted", "via_shared", "stale", "replay", "wrong_host")},
                         {"accepted": 3, "via_shared": 3, "stale": 1, "replay": 1, "wrong_host": 0})
        self.assertEqual(rep["h9"]["wrong_host"], 1)
        self.assertLess(rep["vm"]["age_s"], 5)
        self.assertEqual(o.drops["bad_mac"], 2)
        self.assertNotIn("bad_sig", json.dumps(rep))                                         # nothing is attributed to an unverified label
        self.assertEqual(set(rep), {"vm", "h9"})

    def test_host_counters_are_capped_and_config_labels_cannot_be_squatted(self):
        cfg = dict(self.mod.DEFAULTS, secret=SECRET, page_token=PAGE, names_token=NAMES,
                   host_secrets={"h9": HOST9_SECRET}, servers=[{"id": "x", "host": "real-host"}])
        o = self.mod.Office(cfg)
        self.assertEqual(set(o.host_report(time.time())), {"h9", "real-host"})               # present from the start, zero counts
        for i in range(200):                                                                  # a holder of the shared secret invents labels
            o.ingest(signed(SECRET, host="fake%d" % i, sid="%016x" % (i + 1)), "192.0.2.7")
            time.sleep(0.001)                                                                 # distinct times for the eviction order
        rep = o.host_report(time.time())
        self.assertEqual(len(rep), self.mod.HOST_ROWS + 2)                                   # 64 unpinned rows besides the 2 pinned ones
        self.assertIn("h9", rep)
        self.assertIn("real-host", rep)
        self.assertGreater(o.hosts_evicted, 100)
        self.assertIn("fake199", rep)                                                         # the newest labels stay, the oldest go
        self.assertNotIn("fake0", rep)
        # a real label that shows up late still gets its row, and a shared-secret event under a pinned label is visible
        self.assertTrue(o.ingest(signed(SECRET, host="real-host", sid="f" * 16), "192.0.2.7"))
        self.assertTrue(o.ingest(signed(HOST9_SECRET, host="h9", sid="e" * 16), "192.0.2.7"))
        self.assertTrue(o.ingest(signed(SECRET, host="h9", sid="d" * 16), "192.0.2.7"))
        rep = o.host_report(time.time())
        self.assertEqual((rep["real-host"]["accepted"], rep["real-host"]["via_shared"]), (1, 1))
        self.assertEqual((rep["h9"]["accepted"], rep["h9"]["via_shared"]), (2, 1))

    def test_evidence_rows_go_last_and_evicted_failures_are_kept(self):
        o = self.office
        old = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() - 3600))
        self.assertFalse(o.ingest(signed(SECRET, host="evidence", t=old), "192.0.2.7"))       # the oldest row, with a failure on it
        for i in range(100):
            o.ingest(signed(SECRET, host="fake%d" % i, sid="%016x" % (i + 1)), "192.0.2.7")
        rep = o.host_report(time.time())
        self.assertIn("evidence", rep)                                                        # rows without failures are evicted first
        self.assertEqual(rep["evidence"]["stale"], 1)
        for i in range(100, 200):                                                             # now every row but one is a failure row
            o.ingest(signed(SECRET, host="fake%d" % i, sid="%016x" % (i + 1), t=old), "192.0.2.7")
        self.assertGreater(o.evicted_failures["stale"], 0)                                    # evicted failures are rolled up, not lost
        self.assertEqual(o.evicted_failures["stale"] + sum(r["stale"] for r in o.host_report(time.time()).values()), 101)

    def test_valid_events_are_still_capped(self):
        ok = sum(self.office.ingest(signed(SECRET, sid="%016x" % i, ev="Stop"), "192.0.2.7") for i in range(1000))
        self.assertLess(ok, 700)
        self.assertGreater(self.office.drops["rate"], 0)


class OpenPageTests(ServiceCase):
    """page_auth "none": the page and its API are open, the names post and the signed UDP intake are not."""
    extra = {"page_auth": "none", "page_token": ""}

    def test_page_and_api_need_no_token(self):
        for path in ("/", "/api/state", "/office.js", "/live.js", "/assets.js"):
            self.assertEqual(self.get(path, token=False)[0], 200, path)
        self.assertIn(b"<canvas", self.get("/", token=False)[1])
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **k):
                return None
        try:
            urllib.request.build_opener(NoRedirect).open("http://127.0.0.1:%d/?t=anything" % self.http, timeout=5)
            self.fail("expected a redirect")
        except urllib.error.HTTPError as e:                          # old links land on the page, no cookie is handed out
            self.assertEqual(e.code, 302)
            self.assertEqual(e.headers["Location"], "/")
            self.assertIsNone(e.headers.get("Set-Cookie"))
        self.assertIn("default-src 'none'", self.get("/", token=False)[2]["Content-Security-Policy"])

    def test_names_post_still_needs_its_token(self):
        def post(token):
            req = urllib.request.Request("http://127.0.0.1:%d/api/names" % self.http, data=b"{}", method="POST",
                                         headers={"Authorization": "Bearer " + token} if token is not None else {})
            try:
                with urllib.request.urlopen(req, timeout=5) as r:
                    return r.status
            except urllib.error.HTTPError as e:
                return e.code
        self.assertEqual(post(None), 401)
        self.assertEqual(post(PAGE), 401)
        self.assertEqual(post(""), 401)
        self.assertEqual(post(NAMES), 200)

    def test_udp_intake_still_needs_the_signature(self):
        sid = "ab" * 8
        self.send(b'{"v":1,"sid":"%s","ev":"SessionStart"}' % sid.encode())           # unsigned
        self.send(signed("x" * 32, sid=sid, ev="SessionStart"))                          # wrong secret
        self.assertIsNone(self.person(sid))
        self.event(sid=sid, ev="SessionStart")
        self.assertIsNotNone(self.person(sid))


class PasswordPageTests(ServiceCase):
    """page_auth \"password\": the page (a blurred office) shows, data and the licensed art wait for the password."""
    extra = {"page_auth": "password", "page_token": "", "page_password_hash": HASH}

    def login(self, pw):
        req = urllib.request.Request("http://127.0.0.1:%d/api/login" % self.http, data=json.dumps({"password": pw}).encode(), method="POST",
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, r.headers.get("Set-Cookie")
        except urllib.error.HTTPError as e:
            return e.code, e.headers.get("Set-Cookie")

    def test_page_shows_and_data_waits_for_the_password(self):
        for path in ("/", "/office.js", "/live.js", "/assets.js", "/music.js", "/voices.js", "/officepixel.ttf", "/favicon.ico", "/icon-192.png"):
            self.assertEqual(self.get(path, token=False)[0], 200, path)
        self.assertEqual(self.get("/officepixel.ttf", token=False)[2]["Content-Type"], "font/ttf")
        self.assertEqual(self.get("/favicon.ico", token=False)[2]["Content-Type"], "image/x-icon")
        for path in ("/api/state", "/api/stream", "/assets-limezu.js"):
            self.assertEqual(self.get(path, token=False)[0], 401, path)
        self.assertEqual(self.login("wrong password"), (401, None))
        code, cookie = self.login(PASSWORD)
        self.assertEqual(code, 204)
        for part in ("HttpOnly", "SameSite=Strict", "Max-Age=7776000", "lo=lo2."):
            self.assertIn(part, cookie)
        val = cookie.split(";")[0]
        self.assertEqual(self.get("/api/state", token=False, headers={"Cookie": val})[0], 200)
        code, _, h = self.get("/", token=False, headers={"Cookie": val})
        self.assertEqual(code, 200)
        self.assertIn("lo=lo2.", h["Set-Cookie"])                    # every visit renews the 90 days
        bad = val[:-1] + ("0" if val[-1] != "0" else "1")
        self.assertEqual(self.get("/api/state", token=False, headers={"Cookie": bad})[0], 401)
        self.assertEqual(self.get("/api/state", token=False, headers={"Cookie": "lo=lo2.1." + "0" * 40})[0], 401)   # expired

    def test_wrong_tries_slow_every_check_but_never_lock_the_owner_out(self):
        self.assertEqual(set(self.login("nope %d" % i)[0] for i in range(10)), {401})
        t0 = time.time()
        self.assertEqual(self.login(PASSWORD)[0], 204)                 # the right one still gets in
        self.assertGreater(time.time() - t0, 2.5)                      # after a three-second wait
        self.assertEqual(self.login("")[0], 400)                        # no password, nothing counted


class BilingualNamesTests(ServiceCase):
    """The map sends names in Russian and English; the page picks one, an empty English one falls back to Russian."""

    def post_names(self, names):
        req = urllib.request.Request("http://127.0.0.1:%d/api/names" % self.http, json.dumps(names).encode(), {"Authorization": "Bearer " + NAMES})
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.loads(r.read())["names"]

    def test_both_languages_empty_english_masked_and_old_bodies(self):
        ids = [hashlib.sha256(("local_bi%d" % i).encode()).hexdigest()[:16] for i in range(4)]
        for i in ids:
            self.event(sid=i, ev="PreToolUse", kind="read")
        names = {ids[0]: {"name": "Флот: триаж", "name_en": "Fleet: triage", "goal": "fleet", "now": "Разбираю", "now_en": "Sorting",
                          "needs_him": "Нужен ответ", "needs_him_en": "Needs an answer", "state": "working"},
                 ids[1]: {"name": "Сайт", "name_en": "", "goal": "content", "now": "Правлю", "needs_him": "", "state": "working"},
                 ids[2]: {"name": "Личное", "name_en": "Personal", "goal": "personal", "now": "", "now_en": "", "needs_him": "", "state": "working"},
                 ids[3]: {"name": "Штаб", "goal": "hub", "now": "Сверяю", "needs_him": "", "state": "working"}}   # an old body
        self.assertEqual(self.post_names(names), 4)
        a, b, c, d = (self.person(i) for i in ids)
        self.assertEqual((a["name"], a["name_en"], a["now"], a["now_en"], a["note"], a["note_en"]),
                         ("Флот: триаж", "Fleet: triage", "Разбираю", "Sorting", "Нужен ответ", "Needs an answer"))
        self.assertEqual((b["name"], b["name_en"], b["now_en"]), ("Сайт", "", ""))           # empty English: the page shows Russian
        self.assertEqual((c["name"], c["name_en"], c["now"], c["now_en"], c["note_en"]), ("Личное", "Personal", "", "", ""))
        self.assertEqual((d["name"], d["name_en"], d["now"]), ("Штаб", "", "Сверяю"))
        long = {ids[0]: {"name": "x", "name_en": "y" * 500, "goal": "fleet", "now": "", "needs_him": "", "state": ""}}
        self.post_names(long)
        self.assertEqual(len(self.person(ids[0])["name_en"]), 200)


class StatsTests(ServiceCase):
    """Daily counts for the article: numbers only, behind the page door."""

    def test_daily_counts_hold_no_ids_names_or_hosts(self):
        sid = hashlib.sha256(b"local_stats").hexdigest()[:16]
        names = {sid: {"name": "Тайное имя сессии", "goal": "flagship", "now": "секретная строка", "needs_him": "", "state": "working"}}
        req = urllib.request.Request("http://127.0.0.1:%d/api/names" % self.http, json.dumps(names).encode(), {"Authorization": "Bearer " + NAMES})
        urllib.request.urlopen(req, timeout=5).read()
        self.event(sid=sid, ev="SessionStart", name="Тайное имя сессии", path="/Users/someone/secret", cwd="/Users/someone")   # smuggled fields
        self.event(sid=sid, ev="PreToolUse", kind="edit")
        self.event(sid=sid, ev="PreToolUse", kind="run")
        self.event(sid=sid, ev="Notification", wait="input")
        time.sleep(1.3)
        self.event(sid=sid, ev="UserPromptSubmit")
        self.assertEqual(self.get("/api/stats", token=False)[0], 401)
        code, body, _ = self.get("/api/stats")
        self.assertEqual(code, 200)
        day = json.loads(body)["days"][-1]
        self.assertGreaterEqual(day["sessions_active"], 1)
        self.assertGreaterEqual(day["events_by_kind"]["edit"], 1)
        self.assertGreaterEqual(day["events_by_kind"]["run"], 1)
        self.assertEqual(day["waits_for_you"]["count"], 1)
        self.assertGreaterEqual(day["waits_for_you"]["seconds"][0], 1)
        self.assertGreaterEqual(day["delivery_ms"]["count"], 5)
        self.assertIsNotNone(day["delivery_ms"]["p95"])
        self.assertIn("silent_episodes", day)
        folder = os.path.join(self.dir, "stats")
        files = [f for f in os.listdir(folder) if f.endswith(".json")]
        self.assertTrue(files and all(re.fullmatch(r"\d{4}-\d{2}-\d{2}\.json", f) for f in files))
        text = "".join(open(os.path.join(folder, f), encoding="utf-8").read() for f in files) + body.decode()
        for leak in (sid, SID, "0" * 16, "Тайное", "секрет", "h1", "h9", "Users", "someone", "local_", "mon-a", "chk-a"):
            self.assertNotIn(leak, text)


MUSIC_DIR = tempfile.mkdtemp(prefix="lo-music-")


class WireTests(ServiceCase):
    """The wire panel: the last accepted datagrams as they said themselves, their size and delay; nothing else."""
    extra = {"rooms": {"flagship": {"ru": "Оплата", "en": "Checkout"}, "fleet": {"en": "  Mobile   app  "}, "personal": {"ru": "Свои проекты"},
                       "nowhere": {"en": "Ignored"}, "hub": "not a dict", "content": {"en": "x" * 80}},
             "theme": {"default": " Neon ", "every_min": 15, "extra": "dropped"}, "holidays": [" US", "ca", "mars", 7, "CA"]}

    def test_wire_keeps_the_schema_fields_size_and_delay_only(self):
        sid = hashlib.sha256(b"wire-session").hexdigest()[:16]
        before = self.state()["wire"]
        self.event(sid=sid, ev="PreToolUse", kind="edit", proj="a" * 16, host="h1")
        self.event(sid=sid, ev="Notification", wait="permission", proj="a" * 16, host="h1")
        self.send(b"garbage without a signature")
        w = self.state()["wire"]
        self.assertEqual(w["accepted"], before["accepted"] + 2)
        self.assertGreater(w["bytes"], before["bytes"] + 300)
        self.assertGreaterEqual(w["refused"], before["refused"] + 1)
        last = w["recent"][-2:]
        self.assertEqual([(d["sid"], d["ev"], d["kind"], d["wait"]) for d in last],
                         [(sid, "PreToolUse", "edit", None), (sid, "Notification", None, "permission")])
        for d in w["recent"]:
            self.assertEqual(set(d), {"at", "sid", "ev", "kind", "wait", "bytes", "delay"})
            self.assertTrue(150 < d["bytes"] < 300 and 0 <= d["delay"] < 5000, d)
        self.assertNotIn("h1", json.dumps(w))
        self.assertNotIn("a" * 16, json.dumps(w))

    def test_wire_keeps_the_last_twelve(self):
        for i in range(15):
            self.event(sid="%016x" % (0xabc000 + i), ev="SessionStart")
        self.assertEqual(len(self.state()["wire"]["recent"]), 12)

    def test_rooms_from_the_config_only_known_and_short(self):
        r = self.state()["rooms"]
        self.assertEqual(r, {"flagship": {"ru": "Оплата", "en": "Checkout"}, "fleet": {"en": "Mobile app"},
                             "personal": {"ru": "Свои проекты"}, "content": {"en": "x" * 32}})

    def test_theme_from_the_config_a_known_name_and_its_pace(self):
        self.assertEqual(self.state()["theme"], {"default": "neon", "every_min": 15.0})

    def test_holidays_from_the_config_known_regions_in_order(self):
        self.assertEqual(self.state()["holidays"], ["ca", "us"])

    def test_compaction_tidies_the_desk_and_is_counted(self):
        sid = hashlib.sha256(b"compacting").hexdigest()[:16]
        self.event(sid=sid, ev="PreToolUse", kind="read")
        self.event(sid=sid, ev="PreCompact")
        p = self.person(sid)
        self.assertEqual((p["state"], p["action"]), ("tidy", None))
        self.event(sid=sid, ev="PreToolUse", kind="edit")
        self.assertEqual(self.person(sid)["state"], "work")
        day = json.loads(self.get("/api/stats")[1])["days"][-1]
        self.assertGreaterEqual(day["compactions"], 1)


class ThemeUnknownTests(ServiceCase):
    """A theme the page does not know is no default at all; the page keeps its own."""
    extra = {"theme": {"default": "<script>", "every_min": 0}, "holidays": ["<b>", "mars"]}

    def test_an_unknown_theme_is_none(self):
        self.assertIsNone(self.state()["theme"])

    def test_unknown_regions_are_none_and_the_browser_decides(self):
        self.assertIsNone(self.state()["holidays"])


class MusicTests(ServiceCase):
    extra = {"music_dir": MUSIC_DIR}

    @classmethod
    def setUpClass(cls):
        for n, body in (("b-track.mp3", b"ID3" + bytes(range(97))), ("a-track.mp3", b"ID3xyz"), ("Bad Name.mp3", b"x"), ("notes.txt", b"x")):
            with open(os.path.join(MUSIC_DIR, n), "wb") as f:
                f.write(body)
        super().setUpClass()

    def test_the_playlist_lists_only_tracks_and_needs_the_page(self):
        st, body, _ = self.get("/music/list.json")
        self.assertEqual((st, json.loads(body)), (200, ["a-track.mp3", "b-track.mp3"]))
        self.assertEqual(self.get("/music/list.json", token=False)[0], 401)
        self.assertEqual(self.get("/music/b-track.mp3", token=False)[0], 401)

    def test_a_track_whole_and_by_ranges(self):
        st, body, h = self.get("/music/b-track.mp3")
        self.assertEqual((st, h["Content-Type"], h["Accept-Ranges"], len(body)), (200, "audio/mpeg", "bytes", 100))
        st, body, h = self.get("/music/b-track.mp3", headers={"Range": "bytes=3-6"})
        self.assertEqual((st, body, h["Content-Range"]), (206, bytes(range(4)), "bytes 3-6/100"))
        st, body, h = self.get("/music/b-track.mp3", headers={"Range": "bytes=-2"})
        self.assertEqual((st, body, h["Content-Range"]), (206, bytes([95, 96]), "bytes 98-99/100"))
        self.assertEqual(self.get("/music/b-track.mp3", headers={"Range": "bytes=500-"})[0], 416)

    def test_no_way_out_of_the_music_folder(self):
        for path in ("/music/Bad%20Name.mp3", "/music/notes.txt", "/music/..%2fserver.py", "/music/nope.mp3"):
            self.assertEqual(self.get(path)[0], 404, path)

    def test_the_page_may_play_audio_from_itself(self):
        self.assertIn("media-src 'self'", self.get("/")[2]["Content-Security-Policy"])


class PageAuthConfigTests(unittest.TestCase):
    def load(self, **cfg):
        import importlib.util
        spec = importlib.util.spec_from_file_location("lo_cfg", SERVER)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        base = {"secret": SECRET, "names_token": NAMES}
        base.update(cfg)
        path = os.path.join(tempfile.mkdtemp(prefix="lo-cfg-"), "config.json")
        json.dump(base, open(path, "w"))
        return mod.load_config(path)

    def test_token_is_the_default_and_required(self):
        self.assertEqual(self.load(page_token=PAGE)["page_auth"], "token")
        with self.assertRaises(SystemExit):
            self.load()                                              # no page token and no explicit "none"
        with self.assertRaises(SystemExit):
            self.load(page_token="")                                 # an empty token does not open the page

    def test_password_needs_a_hash_and_checks_it(self):
        with self.assertRaises(SystemExit):
            self.load(page_auth="password")
        self.assertEqual(self.load(page_auth="password", page_password_hash=HASH)["page_auth"], "password")
        import importlib.util
        spec = importlib.util.spec_from_file_location("lo_pw", SERVER)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertTrue(mod.check_password(PASSWORD, HASH))
        self.assertFalse(mod.check_password(PASSWORD + "!", HASH))
        h = mod.hash_password("another one")
        self.assertTrue(mod.check_password("another one", h) and h.startswith("scrypt$") and "another" not in h)

    def test_none_needs_no_page_token_and_typos_stop(self):
        self.assertEqual(self.load(page_auth="none")["page_auth"], "none")
        with self.assertRaises(SystemExit):
            self.load(page_auth="off", page_token=PAGE)


class FolderRoomTests(unittest.TestCase):
    """"rooms_by_folder": a session nobody named goes to a room chosen by its folder's keyed hash; a named one stays where
    its name puts it, and without the setting nothing moves (the names layer's office keeps its layout)."""

    def office(self, **extra):
        import importlib.util
        spec = importlib.util.spec_from_file_location("lo_rooms", SERVER)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod, mod.Office(dict(mod.DEFAULTS, secret=SECRET, page_token=PAGE, names_token=NAMES, **extra))

    def zones(self, o, projs):
        for i, proj in enumerate(projs):
            self.assertTrue(o.ingest(signed(SECRET, sid="%016x" % (i + 1), proj=proj, ev="PreToolUse", kind="edit"), "192.0.2.7"))
        return {p["id"]: p["zone"] for p in o.snapshot()["people"]}

    def test_unnamed_sessions_spread_by_folder_and_keep_their_room(self):
        mod, o = self.office(rooms_by_folder=True)
        projs = ["%016x" % (n * 0x9E3779B97F4A7C15 % (1 << 64)) for n in range(1, 41)]
        z = self.zones(o, projs)
        self.assertGreaterEqual(len(set(z.values())), 6, z)                     # forty folders use most of the eight rooms
        self.assertTrue(set(z.values()) <= set(mod.FOLDER_ROOMS))
        for i, proj in enumerate(projs):                                        # the same folder, the same room, every time
            self.assertEqual(z[o.snapshot()["people"][i]["id"]], mod.folder_room(proj))
        self.assertEqual(mod.folder_room("not-a-hash"), "personal")
        self.assertEqual(mod.folder_room(None), "personal")

    def test_named_sessions_and_offices_without_the_setting_do_not_move(self):
        for extra in ({}, {"rooms_by_folder": False}, {"rooms_by_folder": "yes"}):
            _, o = self.office(**extra)
            self.assertEqual(set(self.zones(o, ["%016x" % (7 ** k) for k in range(1, 9)]).values()), {"personal"}, extra)
        mod, o = self.office(rooms_by_folder=True)
        o.names = {"%016x" % 1: {"name": "A", "name_en": "A", "goal": "flagship", "now": "", "needs_him": "", "state": "", "updated": ""},
                   "%016x" % 2: {"name": "B", "name_en": "B", "goal": "personal", "now": "", "needs_him": "", "state": "", "updated": ""}}
        projs = ["%016x" % 3, "%016x" % 5, "%016x" % 6]                         # folder rooms: upstream, content, career
        z = self.zones(o, projs)
        self.assertEqual(z["%016x" % 1], "flagship")                            # a named row: its goal, not its folder
        self.assertEqual(z["%016x" % 2], "personal")                            # a row named "personal" stays there
        self.assertEqual(z["%016x" % 3], mod.folder_room(projs[2]))             # nobody named it: its folder's room
        self.assertNotEqual(mod.folder_room(projs[0]), "flagship")              # so the first two really did not follow their folders
        self.assertNotEqual(mod.folder_room(projs[1]), "personal")

    def test_a_machine_named_session_keeps_its_folder_room_and_shows_its_step(self):
        body = json.dumps({"%016x" % 1: {"name": "Made-up title", "doing": "Write the test", "next": "Run it"}}).encode()
        mod, o = self.office(rooms_by_folder=True)
        o.set_names(body, fresh=True, source="laptop")
        proj = "%016x" % 5
        z = self.zones(o, [proj])
        p = o.snapshot()["people"][0]
        self.assertEqual((z["%016x" % 1], p["name"], p["doing"], p["next"]), (mod.folder_room(proj), "Made-up title", "Write the test", "Run it"))
        self.assertNotEqual(mod.folder_room(proj), "personal")
        _, o = self.office()                                                    # without the setting: the personal room, no step
        o.set_names(body, fresh=True, source="laptop")
        z = self.zones(o, [proj])
        p = o.snapshot()["people"][0]
        self.assertEqual((z["%016x" % 1], p["name"], p["doing"]), ("personal", "Made-up title", ""))

    def test_fresh_layers_file_and_the_cap_on_machines(self):
        mod, o = self.office()
        one = {"%016x" % 1: {"name": "A", "name_en": ""}}
        self.assertEqual(mod.fresh_layers(one), {"": one})                      # the file of 1.3.0: the layer without a label
        self.assertEqual(mod.fresh_layers({"v": 2, "by": {"desk": one}}), {"desk": one})
        self.assertEqual(mod.fresh_layers({}), {})
        for n in range(mod.FRESH_SOURCES):
            o.set_names(json.dumps(one).encode(), fresh=True, source="m%d" % n)
        with self.assertRaises(ValueError):
            o.set_names(json.dumps(one).encode(), fresh=True, source="one-more")
        o.set_names(b"{}", fresh=True, source="m0")                             # a machine that leaves frees its place
        o.set_names(json.dumps(one).encode(), fresh=True, source="one-more")


class DefaultsTests(unittest.TestCase):
    def test_web_dir_default_in_the_container_layout_and_in_the_repository(self):
        import importlib.util
        import shutil
        d = tempfile.mkdtemp(prefix="lo-layout-")
        os.makedirs(os.path.join(d, "web"))                      # image layout: /app/server.py + /app/web
        shutil.copy(SERVER, os.path.join(d, "server.py"))
        spec = importlib.util.spec_from_file_location("lo_img", os.path.join(d, "server.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertEqual(mod.DEFAULTS["web_dir"], os.path.join(d, "web"))
        spec = importlib.util.spec_from_file_location("lo_repo", SERVER)    # repository layout: service/server.py, web/ one level up
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertEqual(mod.DEFAULTS["web_dir"], os.path.join(ROOT, "web"))

    def test_dockerfile_gives_the_data_folder_to_the_service_user(self):
        text = open(os.path.join(ROOT, "service", "Dockerfile")).read()
        self.assertLess(text.index("chown 10001:10001 /data"), text.index("USER 10001"))
        # files copied from a 0600/0640 checkout must stay readable for the service user (uid 10001)
        self.assertLess(text.index("chmod -R a+rX /app/server.py /app/web"), text.index("USER 10001"))
        self.assertLess(text.rindex("COPY "), text.index("chmod -R a+rX"))


def wav(n=600):
    import io, wave
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(22050); w.writeframes(b"\1\0" * ((n - 44) // 2))
    return buf.getvalue()


class FakeSpeech(http.server.BaseHTTPRequestHandler):
    """Stands in for tts/server.py."""
    asked = []
    mode = "ok"

    def log_message(self, *a):
        pass

    def reply(self, code, body, ctype):
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body))); self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/voices":
            self.reply(200, json.dumps({"voices": [{"id": "ru-a", "lang": "ru", "sex": "m"}, {"id": "en-a", "lang": "en", "sex": "f"},
                                                   {"id": "Bad Id", "lang": "ru"}, {"id": "de-a", "lang": "de"}]}).encode(), "application/json")
        else:
            self.reply(404, b"", "text/plain")

    def do_POST(self):
        FakeSpeech.asked.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        if FakeSpeech.mode == "error":
            self.reply(500, b"synthesis failed", "text/plain")
        elif FakeSpeech.mode == "junk":
            self.reply(200, b"<html>not a wav</html>", "text/html")
        else:
            self.reply(200, wav(), "audio/wav")


class TtsTests(ServiceCase):
    @classmethod
    def setUpClass(cls):
        cls.speech = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeSpeech)
        threading.Thread(target=cls.speech.serve_forever, daemon=True).start()
        cls.extra = {"tts_url": "http://127.0.0.1:%d" % cls.speech.server_address[1], "tts_cache_mb": 0.0012}   # room for two clips
        super().setUpClass()

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        cls.speech.shutdown()

    def say(self, body, token=True, raw=None):
        h = {"Content-Type": "application/json"}
        if token:
            h["Cookie"] = "lo=" + PAGE
        req = urllib.request.Request("http://127.0.0.1:%d/api/tts" % self.http, raw if raw is not None else json.dumps(body).encode(), h, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.read()

    def test_voices_clips_cache_and_ranges(self):
        code, body, _ = self.get("/api/tts/voices")
        self.assertEqual(json.loads(body)["voices"], [{"id": "ru-a", "lang": "ru", "sex": "m"}, {"id": "en-a", "lang": "en", "sex": "f"}])
        self.assertEqual(self.get("/api/tts/voices", token=False)[0], 401)
        FakeSpeech.asked.clear(); FakeSpeech.mode = "ok"
        code, d = self.say({"voice": "ru-a", "text": "  Жду\n тебя. ", "speed": 1.02})
        self.assertEqual(code, 200, d)
        clip = d["clip"]
        self.assertRegex(clip, r"^[0-9a-f]{24}$")
        self.assertEqual(FakeSpeech.asked, [{"voice": "ru-a", "text": "Жду тебя.", "speed": 1.0}])   # tidied, speed snapped to a step
        self.assertEqual(self.say({"voice": "ru-a", "text": "Жду тебя.", "speed": 0.99}), (200, {"clip": clip}))
        self.assertEqual(len(FakeSpeech.asked), 1)                                                    # the second time from the cache
        code, body, h = self.get("/api/tts/%s.wav" % clip)
        self.assertEqual((code, body[:4], h["Content-Type"]), (200, b"RIFF", "audio/wav"))
        code, body, h = self.get("/api/tts/%s.wav" % clip, headers={"Range": "bytes=0-3"})
        self.assertEqual((code, body, h["Content-Range"]), (206, b"RIFF", "bytes 0-3/600"))
        self.assertEqual(self.get("/api/tts/%s.wav" % clip, token=False)[0], 401)
        self.assertEqual(self.get("/api/tts/%s.wav" % ("0" * 24))[0], 404)
        self.assertEqual(self.get("/api/tts/../config.wav")[0], 404)
        self.assertEqual(self.say({"voice": "ru-a", "text": "Жду."}, token=False)[0], 401)
        self.assertEqual(self.say({"voice": "zz", "text": "Жду."})[0], 404)
        self.assertEqual(self.say({"voice": "ru-a", "text": "я" * 161})[0], 400)                   # only short phrases
        self.assertEqual(self.say({"voice": "ru-a", "text": " "})[0], 400)
        self.assertEqual(self.say(None, raw=b"{nope")[0], 400)
        self.assertEqual(self.say(None, raw=b"x" * 3000)[0], 413)
        # the cache keeps about two clips: the oldest goes first
        self.assertEqual(self.say({"voice": "ru-a", "text": "Правлю код."})[0], 200)
        self.assertEqual(self.say({"voice": "en-a", "text": "Done!"})[0], 200)
        self.assertEqual(self.get("/api/tts/%s.wav" % clip)[0], 404)
        self.assertEqual(len([n for n in os.listdir(os.path.join(self.dir, "tts")) if n.endswith(".wav")]), 2)
        FakeSpeech.mode = "error"
        self.assertEqual(self.say({"voice": "ru-a", "text": "Сломалось."})[0], 502)
        FakeSpeech.mode = "junk"
        self.assertEqual(self.say({"voice": "ru-a", "text": "Не звук."})[0], 502)
        FakeSpeech.mode = "ok"
        self.assertEqual(self.say({"voice": "ru-a", "text": "Снова работаю."})[0], 200)            # an error is not a down server


class TtsDownTests(ServiceCase):
    @classmethod
    def setUpClass(cls):
        s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()        # nobody listens there
        cls.extra = {"tts_url": "http://127.0.0.1:%d" % port}
        super().setUpClass()

    def test_no_speech_server_no_voices_quick_503(self):
        self.assertEqual(json.loads(self.get("/api/tts/voices")[1]), {"voices": []})
        req = urllib.request.Request("http://127.0.0.1:%d/api/tts" % self.http, json.dumps({"voice": "ru-a", "text": "Жду."}).encode(),
                                     {"Cookie": "lo=" + PAGE, "Content-Type": "application/json"}, method="POST")
        t0 = time.monotonic()
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(cm.exception.code, 503)
        cm.exception.close()
        self.assertLess(time.monotonic() - t0, 1.0)



class NoTtsTests(ServiceCase):
    def test_no_tts_url_no_voices_and_503(self):
        self.assertEqual(json.loads(self.get("/api/tts/voices")[1]), {"voices": []})
        req = urllib.request.Request("http://127.0.0.1:%d/api/tts" % self.http, json.dumps({"voice": "ru-a", "text": "Жду."}).encode(),
                                     {"Cookie": "lo=" + PAGE, "Content-Type": "application/json"}, method="POST")
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(cm.exception.code, 503)
        cm.exception.close()
        self.assertEqual(self.get("/api/tts/%s.wav" % ("0" * 24))[0], 404)


class TtsConfigTests(unittest.TestCase):
    def test_tts_url_must_be_http(self):
        d = tempfile.mkdtemp(prefix="lo-cfg-")
        p = os.path.join(d, "c.json")
        json.dump({"secret": SECRET, "page_token": PAGE, "names_token": NAMES, "tts_url": "file:///etc/passwd"}, open(p, "w"))
        r = subprocess.run([sys.executable, SERVER, "--config", p], capture_output=True, text=True, timeout=10)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("tts_url", r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
