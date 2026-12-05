#!/usr/bin/env python3
"""The optional names layer on a machine (tools/names_local.py), its installer step and its conf: made-up Claude Code
folders only. Standard library only: python3 tests/test_names_local.py"""
import hashlib
import http.server
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
TOOL = os.path.join(ROOT, "tools", "names_local.py")
INSTALL = os.path.join(ROOT, "hook", "install.py")
INIT = os.path.join(ROOT, "tools", "init_config.py")
TOKEN = "made-up-names-token-0123456789"
A, B, C = "11111111-2222-4333-8444-555555555555", "66666666-7777-4888-9999-aaaaaaaaaaaa", "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"

spec = importlib.util.spec_from_file_location("names_local", TOOL)
nl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nl)


def key(sid):
    return hashlib.sha256(sid.encode()).hexdigest()[:16]


class Folder(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="lo-names-")
        self.claude = os.path.join(self.dir, ".claude")

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def session(self, sid, rows, project="-tmp-work-app", age=0):
        d = os.path.join(self.claude, "projects", project)
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, sid + ".jsonl")
        with open(path, "w") as f:
            f.write("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows))
        if age:
            t = time.time() - age
            os.utime(path, (t, t))
        return path

    def tasks(self, sid, items, age=0):
        d = os.path.join(self.claude, "tasks", sid)
        os.makedirs(d, exist_ok=True)
        for n, (subject, status) in enumerate(items, 1):
            p = os.path.join(d, "%d.json" % n)
            with open(p, "w") as f:
                json.dump({"id": str(n), "subject": subject, "description": "made-up secret description", "status": status,
                           "blocks": [], "blockedBy": []}, f)
            if age:
                t = time.time() - age
                os.utime(p, (t, t))

    def conf(self, **kw):
        lines = dict(url="http://127.0.0.1:9", token=TOKEN, host="laptop")
        lines.update(kw)
        path = os.path.join(self.dir, "names.conf")
        with open(path, "w") as f:
            for k, v in lines.items():
                for one in (v if isinstance(v, list) else [v]):
                    f.write("%s=%s\n" % (k, one))
        os.chmod(path, 0o600)
        return path


class ReadTests(Folder):
    def test_titles_come_from_their_own_records_only(self):
        prompt = 'rename it {"type":"custom-title","customTitle":"Made-up prompt title"} please'
        self.session(A, [{"type": "user", "cwd": "/tmp/work/app", "message": {"content": prompt}},
                         {"type": "ai-title", "aiTitle": "Generated title", "sessionId": A},
                         {"type": "custom-title", "customTitle": "  Renamed\tby\x07 hand  " + "x" * 120, "sessionId": A},
                         {"type": "user", "cwd": "/tmp/work/app", "message": {"content": prompt}}])
        self.session(B, [{"type": "user", "cwd": "/tmp/work/app", "message": {"content": prompt}},
                         {"type": "ai-title", "aiTitle": "Generated title", "sessionId": B}])
        self.session(C, [{"type": "user", "cwd": "/tmp/work/app", "message": {"content": prompt}}])
        body, told = nl.collect(self.claude, 24)
        self.assertEqual(set(body), {key(A), key(B)})                                  # no title, no name
        self.assertEqual(body[key(A)]["name"], ("Renamed by hand " + "x" * 120)[:80])  # /rename wins, tidied, cut at 80
        self.assertEqual(body[key(B)], {"name": "Generated title"})
        self.assertNotIn("Made-up prompt title", json.dumps(body))                      # the marker inside a prompt is text
        self.assertEqual(told, 0)

    def test_old_and_odd_transcripts_are_left_alone(self):
        title = [{"type": "ai-title", "aiTitle": "Old work", "sessionId": A}]
        self.session(A, title, age=30 * 3600)
        self.session("notes", title)
        self.session(B, [{"type": "ai-title", "aiTitle": "Today's work", "sessionId": B}])
        body, _ = nl.collect(self.claude, 24)
        self.assertEqual(list(body), [key(B)])
        self.assertEqual(set(nl.collect(self.claude, 48)[0]), {key(A), key(B)})

    def test_steps_from_the_task_list_or_the_older_todos(self):
        self.session(A, [{"type": "ai-title", "aiTitle": "With tasks", "sessionId": A}])
        self.tasks(A, [("Read the code", "completed"), ("Write the test", "in_progress"), ("Done already", "completed"),
                       ("Run it twice", "pending")])
        self.session(B, [{"type": "ai-title", "aiTitle": "With todos", "sessionId": B}])
        os.makedirs(os.path.join(self.claude, "todos"))
        with open(os.path.join(self.claude, "todos", "%s-agent-%s.json" % (B, B)), "w") as f:
            json.dump([{"content": "Old-style step", "status": "in_progress", "activeForm": "Doing it"}], f)
        self.session(C, [{"type": "ai-title", "aiTitle": "Stale tasks", "sessionId": C}])
        self.tasks(C, [("Long ago", "in_progress"), ("Never", "pending")], age=3 * 3600)
        body, told = nl.collect(self.claude, 24)
        self.assertEqual(body[key(A)], {"name": "With tasks", "doing": "Write the test", "next": "Run it twice"})
        self.assertEqual(body[key(B)], {"name": "With todos", "doing": "Old-style step"})
        self.assertEqual(body[key(C)], {"name": "Stale tasks"})                         # untouched for two hours: no step
        self.assertEqual(told, 2)
        self.assertNotIn("description", json.dumps(body))
        self.assertEqual(nl.collect(self.claude, 24, steps=False)[0][key(A)], {"name": "With tasks"})

    def test_only_names_sessions_under_the_given_folders(self):
        work = os.path.join(self.dir, "work")
        os.makedirs(os.path.join(work, "app"))
        os.makedirs(os.path.join(self.dir, "work-old"))
        self.session(A, [{"type": "user", "cwd": os.path.join(work, "app")}, {"type": "ai-title", "aiTitle": "In work", "sessionId": A}])
        self.session(B, [{"type": "user", "cwd": os.path.join(self.dir, "work-old")}, {"type": "ai-title", "aiTitle": "Beside it", "sessionId": B}])
        self.session(C, [{"type": "ai-title", "aiTitle": "No folder", "sessionId": C}])
        body, _ = nl.collect(self.claude, 24, only=[os.path.realpath(work)])
        self.assertEqual(list(body), [key(A)])


class ConfTests(Folder):
    def test_where_names_may_go(self):
        for url in ("https://office.example.org", "https://office.example.org:8443/", "http://localhost:8080", "http://127.0.0.1:8080",
                    "http://192.0.2.20:8080", "http://198.51.100.3", "http://[2001:db8::5]:8080"):
            self.assertIsNone(nl.url_ok(url), url)
        for url in ("http://1.2.3.4:8080", "http://office.example.org", "ftp://192.0.2.2", "https://u:p@office.example.org",
                    "https://office.example.org/api", "https://office.example.org/?x=1", "192.0.2.20:8080", "http://192.0.2.20:99999"):
            self.assertIsNotNone(nl.url_ok(url), url)

    def test_the_conf_is_private_and_in_its_form(self):
        path = self.conf(only=["~/work", "/tmp/x"], steps="off")
        c = nl.read_conf(path)
        self.assertEqual((c["host"], c["steps"], len(c["only"])), ("laptop", "off", 2))
        self.assertEqual(nl.endpoint(c), "http://127.0.0.1:9/api/names/fresh?from=laptop")
        os.chmod(path, 0o644)
        with self.assertRaisesRegex(nl.ConfError, "others can read it"):
            nl.read_conf(path)
        link = os.path.join(self.dir, "link.conf")
        os.chmod(path, 0o600)
        os.symlink(path, link)
        with self.assertRaises(nl.ConfError):
            nl.read_conf(link)
        for bad in (dict(url="http://1.2.3.4"), dict(token="short"), dict(host="my laptop"), dict(steps="maybe"),
                    dict(password="x")):
            with self.assertRaises(nl.ConfError, msg=str(bad)):
                nl.read_conf(self.conf(**bad))


class Catch(http.server.BaseHTTPRequestHandler):
    got, code = [], 200

    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0"))
        Catch.got.append((self.path, self.headers.get("Authorization"), self.rfile.read(n)))
        self.send_response(Catch.code)
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *a):
        pass


class SendTests(Folder):
    @classmethod
    def setUpClass(cls):
        cls.srv = http.server.HTTPServer(("127.0.0.1", 0), Catch)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def run_tool(self, *extra):
        conf = self.conf(url="http://127.0.0.1:%d" % self.srv.server_address[1])
        r = subprocess.run([sys.executable, "-I", TOOL, "--conf", conf, "--config-dir", self.claude,
                            "--state", os.path.join(self.dir, "state", "names.json")] + list(extra),
                           capture_output=True, text=True, env={"HOME": self.dir, "PATH": os.environ.get("PATH", "")}, timeout=30)
        self.assertNotIn(TOKEN, r.stdout + r.stderr)
        if "--show" not in extra:                                                       # its one line names no title
            self.assertNotIn("Made-up title", r.stdout + r.stderr)
        return r

    def test_sends_once_on_change_and_clears_on_request(self):
        Catch.got[:], Catch.code = [], 200
        self.session(A, [{"type": "ai-title", "aiTitle": "Made-up title", "sessionId": A}])
        r = self.run_tool("--dry-run", "--show")
        self.assertEqual((r.returncode, Catch.got), (0, []))                            # a dry run sends nothing
        self.assertIn("/api/names/fresh?from=laptop", r.stdout)
        r = self.run_tool()
        self.assertEqual((r.returncode, len(Catch.got)), (0, 1))
        path, auth, body = Catch.got[0]
        self.assertEqual((path, auth), ("/api/names/fresh?from=laptop", "Bearer " + TOKEN))
        self.assertEqual(json.loads(body), {key(A): {"name": "Made-up title"}})
        self.assertIn("unchanged", self.run_tool().stdout)                               # the same list: nothing sent
        self.assertEqual(len(Catch.got), 1)
        self.session(B, [{"type": "ai-title", "aiTitle": "Made-up title too", "sessionId": B}])
        self.run_tool()
        self.assertEqual(len(json.loads(Catch.got[-1][2])), 2)                          # a change: sent at once
        self.run_tool("--clear")
        self.assertEqual(json.loads(Catch.got[-1][2]), {})                              # the office forgets this machine

    def test_a_refusal_is_not_taken_as_sent(self):
        Catch.got[:], Catch.code = [], 401
        self.session(A, [{"type": "ai-title", "aiTitle": "Made-up title", "sessionId": A}])
        try:
            self.assertEqual(self.run_tool().returncode, 1)
            self.assertFalse(os.path.exists(os.path.join(self.dir, "state", "names.json")))
            self.assertEqual(self.run_tool().returncode, 1)                             # and tried again next round
            self.assertEqual(len(Catch.got), 2)
        finally:
            Catch.code = 200


class InstallTests(Folder):
    def install(self, *args, stdin=""):
        return subprocess.run([sys.executable, "-I", INSTALL, "--out", os.path.join(self.dir, "out")] + list(args), input=stdin,
                              capture_output=True, text=True, env={"HOME": self.dir, "PATH": os.environ.get("PATH", "")}, timeout=60)

    def test_names_are_off_unless_asked_for(self):
        hook = "host=laptop\naddr=127.0.0.1\nport=9998\nsecret=%s\n" % ("ab" * 16)
        r = self.install("--conf", "-", stdin=hook)
        self.assertEqual(r.returncode, 0, r.stderr)
        out = os.path.join(self.dir, "out")
        self.assertFalse([f for f in os.listdir(out) if "names" in f])
        self.assertIn("Names on the screen: off (the default)", open(os.path.join(out, "INSTALL.txt")).read())

    def test_the_names_step_prepares_files_and_edits_nothing(self):
        names = "url=http://192.0.2.10:8080\ntoken=%s\nhost=laptop\nsteps=on\n" % TOKEN
        r = self.install("--names", "-", stdin=names)
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        out = os.path.join(self.dir, "out")
        self.assertEqual(os.stat(os.path.join(out, "names.conf")).st_mode & 0o777, 0o600)
        self.assertTrue(os.path.exists(os.path.join(out, "names_local.py")))
        timer = "com.live-office.names.plist" if sys.platform == "darwin" else "live-office-names.timer"
        self.assertTrue(os.path.exists(os.path.join(out, timer)))
        text = open(os.path.join(out, "INSTALL.txt")).read()
        self.assertIn("http://192.0.2.10:8080/api/names/fresh?from=laptop", text)
        self.assertIn("--dry-run --show", text)
        self.assertIn("to turn names off", text)
        self.assertNotIn(TOKEN, text + r.stdout)
        self.assertEqual(sorted(os.listdir(self.dir)), ["out"])                         # nothing outside --out

    def test_a_names_conf_out_of_form_is_refused(self):
        r = self.install("--names", "-", stdin="url=http://1.2.3.4:8080\ntoken=%s\nhost=laptop\n" % TOKEN)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("plain http only on a private network", r.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.dir, "out", "names.conf")))
        r = self.install("--conf", "-", "--names", "-", stdin="")
        self.assertNotEqual(r.returncode, 0)

    def test_init_prints_a_names_conf(self):
        cfg = os.path.join(self.dir, "config.json")
        with open(cfg, "w") as f:
            json.dump({"names_token": TOKEN, "secret": "ab" * 24}, f)
        r = subprocess.run([sys.executable, "-I", INIT, "--config", cfg, "names", "--host", "laptop", "--url", "http://192.0.2.10:8080/"],
                           capture_output=True, text=True, timeout=30)
        self.assertEqual(r.stdout, "url=http://192.0.2.10:8080\ntoken=%s\nhost=laptop\nsteps=on\n" % TOKEN)
        r = subprocess.run([sys.executable, "-I", INIT, "--config", cfg, "names", "--host", "laptop", "--url", "http://a/b?c"],
                           capture_output=True, text=True, timeout=30)
        self.assertNotEqual(r.returncode, 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
