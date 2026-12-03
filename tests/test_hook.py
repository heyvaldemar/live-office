#!/usr/bin/env python3
"""Tests for hook/live_office_hook.py and hook/merge_settings.py (stdlib only).

Run on any host:  python3 tests/test_hook.py
The latency test uses the interpreter that runs the tests, with the flags the
installed command uses (-I -S). Limit: p95 < 30 ms with the service down.
"""
import hashlib
import hmac
import json
import os
import re
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOK = os.path.join(ROOT, "hook", "live_office_hook.py")
MERGE = os.path.join(ROOT, "hook", "merge_settings.py")
SECRET = "0123456789abcdef0123456789abcdef"
P95_LIMIT_MS = float(os.environ.get("LIVE_OFFICE_P95_MS", "30"))
FLAGS = ["-I", "-S"]


class Env:
    """A throwaway HOME, cwd, TMPDIR and config, plus a UDP listener."""

    def __init__(self, port=None, perms=0o600, addr="127.0.0.1", write_config=True):
        self.dir = tempfile.mkdtemp(prefix="lo-test-")
        self.home = os.path.join(self.dir, "home")
        self.cwd = os.path.join(self.dir, "work")
        self.tmp = os.path.join(self.dir, "tmp")
        for d in (self.home, self.cwd, self.tmp):
            os.makedirs(d)
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.settimeout(1.5)
        self.port = port if port is not None else self.sock.getsockname()[1]
        self.config = os.path.join(self.home, "hook.conf")
        if write_config:
            self.write_conf(addr=addr, port=self.port, perms=perms)

    def write_conf(self, host="testhost", addr="127.0.0.1", port=None, secret=SECRET, perms=0o600, raw=None):
        with open(self.config, "wb") as f:
            f.write(raw if raw is not None else
                    ("host=%s\naddr=%s\nport=%s\nsecret=%s\n" % (host, addr, port, secret)).encode())
        os.chmod(self.config, perms)

    def env(self, **extra):
        e = {"HOME": self.home, "TMPDIR": self.tmp, "PATH": os.environ.get("PATH", ""),
             "LIVE_OFFICE_CONFIG": self.config, "SYSTEMROOT": os.environ.get("SYSTEMROOT", "")}
        e.update(extra)
        return {k: v for k, v in e.items() if v != ""}

    def run(self, stdin, **extra):
        t = time.perf_counter()
        p = subprocess.run([sys.executable] + FLAGS + [HOOK], input=stdin, capture_output=True,
                           cwd=self.cwd, env=self.env(**extra))
        return p.returncode, p.stdout, p.stderr, (time.perf_counter() - t) * 1000

    def recv(self):
        try:
            return self.sock.recvfrom(4096)[0]
        except socket.timeout:
            return None

    def close(self):
        self.sock.close()

    def snapshot(self):
        snap = {}
        for base in (self.home, self.cwd, self.tmp, os.path.dirname(HOOK)):
            for dp, dn, fn in os.walk(base):
                for n in dn + fn:
                    p = os.path.join(dp, n)
                    st = os.lstat(p)
                    snap[p] = (st.st_size, st.st_mtime_ns, st.st_mode)
        return snap


def event(name, **kw):
    e = {"session_id": "sess-abc-123", "transcript_path": "/home/someone/.claude/projects/-secret-folder/x.jsonl",
         "cwd": "/home/someone/secret-folder", "hook_event_name": name}
    e.update(kw)
    return json.dumps(e).encode()


def parse(datagram):
    payload, _, mac = datagram.rpartition(b"\n")
    return payload, mac.decode(), json.loads(payload)


class HookTests(unittest.TestCase):
    def setUp(self):
        self.e = Env()

    def tearDown(self):
        self.e.close()

    # --- what is sent -------------------------------------------------
    def test_datagram_shape_and_signature(self):
        rc, out, err, _ = self.e.run(event("PreToolUse", tool_name="Bash", tool_input={"command": "ls"}))
        self.assertEqual(rc, 0)
        payload, mac, obj = parse(self.e.recv())
        self.assertEqual(set(obj), {"v", "t", "host", "sid", "proj", "ev", "kind", "wait"})
        self.assertEqual(obj["v"], 1)
        self.assertEqual(obj["host"], "testhost")
        self.assertEqual(obj["ev"], "PreToolUse")
        self.assertEqual(obj["kind"], "run")
        self.assertIsNone(obj["wait"])
        self.assertEqual(obj["sid"], hashlib.sha256(b"sess-abc-123").hexdigest()[:16])
        self.assertEqual(obj["proj"], hmac.new(SECRET.encode(), b"proj\0/home/someone/secret-folder", hashlib.sha256).hexdigest()[:16])
        self.assertNotEqual(obj["proj"], hashlib.sha256(b"/home/someone/secret-folder").hexdigest()[:16])
        self.assertRegex(obj["t"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")
        good = hmac.new(SECRET.encode(), payload, hashlib.sha256).hexdigest()
        self.assertTrue(hmac.compare_digest(mac, good))
        self.assertLess(len(payload) + len(mac) + 1, 400)

    def test_host_session_id_wins(self):
        self.e.run(event("Stop"), CLAUDE_CODE_HOST_SESSION_ID="local_xyz")
        obj = parse(self.e.recv())[2]
        self.assertEqual(obj["sid"], hashlib.sha256(b"local_xyz").hexdigest()[:16])

    def test_kind_by_tool_name_only(self):
        table = {
            "Edit": "edit", "Write": "edit", "MultiEdit": "edit", "NotebookEdit": "edit",
            "Bash": "run", "mcp__Claude_Browser__navigate": "browser",
            "mcp__claude-in-chrome__computer": "browser", "WebFetch": "web", "WebSearch": "web",
            "Read": "read", "Grep": "read", "Glob": "read", "Agent": "agent", "Task": "agent",
            "AskUserQuestion": "ask", "mcp__other__thing": "other", "TodoWrite": "other",
        }
        for tool, kind in table.items():
            self.e.run(event("PostToolUse", tool_name=tool, tool_input={"x": 1}))
            self.assertEqual(parse(self.e.recv())[2]["kind"], kind, tool)

    def test_notification_wait_flag(self):
        cases = [("permission_prompt", "permission"), ("idle_prompt", "input"),
                 ("elicitation_dialog", "input"), ("auth_success", None)]
        for ntype, wait in cases:
            self.e.run(event("Notification", notification_type=ntype,
                             message="Claude needs your permission to use Bash: rm -rf /secret"))
            obj = parse(self.e.recv())[2]
            self.assertEqual(obj["wait"], wait, ntype)
            self.assertIsNone(obj["kind"])

    def test_event_mapping(self):
        for src, want in [("SessionStart", "SessionStart"), ("SessionEnd", "SessionEnd"),
                          ("UserPromptSubmit", "UserPromptSubmit"), ("Stop", "Stop"),
                          ("StopFailure", "Stop"), ("SubagentStart", "SubagentStart"),
                          ("SubagentStop", "SubagentStop"), ("PostToolUseFailure", "PostToolUse"),
                          ("PreCompact", "PreCompact"), ("Interrupt", "Stop")]:
            self.e.run(event(src))
            self.assertEqual(parse(self.e.recv())[2]["ev"], want, src)

    def test_unknown_event_sends_nothing(self):
        for name in ("PostCompact", "PreModelRequest", "CwdChanged"):
            self.e.run(event(name))
            self.assertIsNone(self.e.recv(), name)

    def test_permission_request_is_a_permission_wait(self):
        self.e.run(event("PermissionRequest", tool_name="Bash", tool_input={"command": "rm -rf /secret-folder"}))
        payload, _, d = parse(self.e.recv())
        self.assertEqual((d["ev"], d["wait"], d["kind"]), ("Notification", "permission", None))
        self.assertNotIn(b"secret", payload)

    def test_codex_input_gives_the_same_datagram(self):
        """Codex runs the hook from ~/.codex/hooks.json with the same top-level fields; its edit tool is apply_patch."""
        codex = {"session_id": "019a-codex-thread", "transcript_path": "/home/someone/.codex/sessions/x.jsonl", "cwd": "/home/someone/secret-folder",
                 "model": "gpt-PLANTED", "turn_id": "t1", "tool_use_id": "c1"}
        for tool, kind in (("apply_patch", "edit"), ("Bash", "run"), ("mcp__fs__read", "other")):
            self.e.run(json.dumps(dict(codex, hook_event_name="PreToolUse", tool_name=tool,
                                       tool_input={"command": "*** Begin Patch secret-folder"})).encode())
            payload, _, d = parse(self.e.recv())
            self.assertEqual((d["ev"], d["kind"]), ("PreToolUse", kind), tool)
            self.assertNotIn(b"secret", payload)
            self.assertNotIn(b"PLANTED", payload)

    def test_other_clis_event_names(self):
        """Gemini CLI, Crush and Auggie name their events their own way; the datagram keeps the schema's ten."""
        for src, want in [("BeforeTool", "PreToolUse"), ("AfterTool", "PostToolUse"), ("BeforeAgent", "UserPromptSubmit"),
                          ("AfterAgent", "Stop"), ("PreCompress", "PreCompact"), ("TurnStart", "UserPromptSubmit"),
                          ("TurnEnd", "Stop"), ("PromptSubmit", "UserPromptSubmit")]:
            self.e.run(event(src))
            self.assertEqual(parse(self.e.recv())[2]["ev"], want, src)
        for name in ("BeforeModel", "AfterModel", "BeforeToolSelection", "PermissionResult", "PostCompact"):   # nothing the office shows
            self.e.run(event(name))
            self.assertIsNone(self.e.recv(), name)

    def test_other_clis_tool_names(self):
        table = {"run_shell_command": "run", "write_file": "edit", "replace": "edit", "read_file": "read", "read_many_files": "read",
                 "grep_search": "read", "list_directory": "read", "web_fetch": "web", "google_web_search": "web", "invoke_agent": "agent",
                 "ask_user": "ask", "ask_user_question": "ask", "exec": "run", "bash": "run", "write": "edit", "multiedit": "edit",
                 "view": "read", "ls": "read", "fetch": "web", "agentic_fetch": "web", "agent_dispatch": "agent", "question": "ask",
                 "Execute": "run", "Create": "edit", "ApplyPatch": "edit", "LS": "read", "FetchUrl": "web",
                 "str-replace-editor": "edit", "save-file": "edit", "launch-process": "run", "web-search": "web", "codebase-retrieval": "read",
                 "write_todos": "other", "save_memory": "other", "todo_write": "other", "github-api": "other"}
        for tool, kind in table.items():
            self.e.run(event("PreToolUse", tool_name=tool, tool_input={"x": 1}))
            self.assertEqual(parse(self.e.recv())[2]["kind"], kind, tool)

    def test_other_clis_waits(self):
        for ntype, wait in (("ToolPermission", "permission"), ("agent_idle", "input"), ("info", None), ("shell_completed", None)):
            self.e.run(event("Notification", notification_type=ntype, message="needs permission for acme-secret"))
            self.assertEqual(parse(self.e.recv())[2]["wait"], wait, ntype)

    def test_auggie_conversation_id_is_the_session(self):
        aug = {"hook_event_name": "PreToolUse", "hook_type": "PreToolUse", "conversation_id": "conv-secret-1", "cwd": "/home/someone/secret-folder",
               "workspace_roots": ["/home/someone/secret-folder"], "tool_name": "bash", "tool_input": {"command": "cat secret"}}
        self.e.run(json.dumps(aug).encode())
        payload, _, d = parse(self.e.recv())
        self.assertEqual(d["sid"], hashlib.sha256(b"conv-secret-1").hexdigest()[:16])
        self.assertEqual((d["ev"], d["kind"]), ("PreToolUse", "run"))
        self.assertNotIn(b"secret", payload)
        both = dict(aug, session_id="sess-wins")                               # session_id first when both are there
        self.e.run(json.dumps(both).encode())
        self.assertEqual(parse(self.e.recv())[2]["sid"], hashlib.sha256(b"sess-wins").hexdigest()[:16])

    def test_no_tool_input_and_no_private_text_leaves(self):
        secrets = ["sk-ant-SECRETKEY123", "ghp_TOKENTOKEN", "rm -rf /very/private/path", "/home/someone/secret-folder",
                   "passw0rd!", "https://internal.example/secret", "PROMPT-TEXT-XYZ", "Привет-секрет", "secret-folder"]
        tool_input = {"command": "curl -H 'Authorization: Bearer sk-ant-SECRETKEY123' " + secrets[2],
                      "file_path": "/home/someone/secret-folder/passw0rd!.txt", "content": "ghp_TOKENTOKEN",
                      "url": secrets[5], "prompt": secrets[6], "note": secrets[7]}
        for name, extra in [("PreToolUse", {"tool_name": "Write", "tool_input": tool_input}),
                            ("PostToolUse", {"tool_name": "Bash", "tool_input": tool_input, "tool_response": {"stdout": "ghp_TOKENTOKEN"}}),
                            ("UserPromptSubmit", {"prompt": "PROMPT-TEXT-XYZ passw0rd!"}),
                            ("Notification", {"message": "rm -rf /very/private/path", "notification_type": "permission_prompt"}),
                            ("SessionStart", {"source": "startup", "model": "x", "agent_type": "secret-folder"})]:
            self.e.run(event(name, **extra))
            dg = self.e.recv()
            self.assertIsNotNone(dg, name)
            for s in secrets:
                self.assertNotIn(s.encode(), dg, "%s leaked %r" % (name, s))
            obj = parse(dg)[2]
            self.assertEqual(set(obj), {"v", "t", "host", "sid", "proj", "ev", "kind", "wait"})
            for banned in ("tool_input", "command", "file_path", "prompt", "message", "cwd", "path"):
                self.assertNotIn(banned, obj)

    def test_oversize_input_uses_head_fields(self):
        big = ('{"session_id":"sess-abc-123","cwd":"/home/someone/secret-folder","hook_event_name":"PreToolUse",'
               '"tool_name":"Write","tool_input":{"content":"' + "A" * (3 * 1024 * 1024) + '"}}').encode()
        rc, out, err, ms = self.e.run(big)
        self.assertEqual(rc, 0)
        obj = parse(self.e.recv())[2]
        self.assertEqual((obj["ev"], obj["kind"]), ("PreToolUse", "edit"))

    # --- quiet and safe -------------------------------------------------
    def test_stdout_stderr_empty_and_exit_zero_on_garbage(self):
        inputs = [b"", b"\x00\xff\xfe\x80garbage", b"{", b"[]", b"null", b"123", b'"x"', b"{}", b'{"hook_event_name":5}',
                  b'{"hook_event_name":"Stop"}', b'{"hook_event_name":"Stop","session_id":7}',
                  b"\xef\xbb\xbf{\"hook_event_name\":\"Stop\",\"session_id\":\"s\"}", b"A" * (5 * 1024 * 1024),
                  b'{"session_id":"s","hook_event_name":"Stop","cwd":' + b"[" * 5000 + b"]" * 5000 + b"}"]
        for stdin in inputs:
            for extra in ({}, {"LIVE_OFFICE_CONFIG": os.path.join(self.e.dir, "missing.json")}):
                rc, out, err, _ = self.e.run(stdin, **extra)
                self.assertEqual((rc, out, err), (0, b"", b""), stdin[:30])

    def test_closed_stdin(self):
        p = subprocess.run([sys.executable] + FLAGS + [HOOK], stdin=subprocess.DEVNULL, capture_output=True,
                           env=self.e.env(), cwd=self.e.cwd)
        self.assertEqual((p.returncode, p.stdout, p.stderr), (0, b"", b""))

    def test_closed_stdout_stderr_still_exit_zero(self):
        p = subprocess.run([sys.executable] + FLAGS + [HOOK], input=event("Stop"), stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, env=self.e.env(), cwd=self.e.cwd)
        self.assertEqual(p.returncode, 0)

    def test_bad_config_sends_nothing_and_stays_quiet(self):
        good = "addr=127.0.0.1\nport=%d\nsecret=%s\n" % (self.e.port, SECRET)
        for body in (b"", b"{", b"\x00\xff\xfe", b"host=h\n", ("host=a b\"c\n" + good).encode(),
                     b"host=h\naddr=localhost\nport=9\nsecret=0123456789abcdef\n",
                     b"host=h\naddr=127.0.0.1\nport=x\nsecret=0123456789abcdef\n",
                     b"host=h\naddr=127.0.0.1\nport=9\nsecret=short\n",
                     b"host=h\naddr=127.0.0.1\nport=70000\nsecret=0123456789abcdef\n"):
            self.e.write_conf(raw=body)
            rc, out, err, _ = self.e.run(event("Stop"))
            self.assertEqual((rc, out, err), (0, b"", b""))
            self.assertIsNone(self.e.recv(), body)

    @unittest.skipIf(os.name == "nt", "POSIX modes")
    def test_secret_file_readable_by_others_is_not_used(self):
        os.chmod(self.e.config, 0o644)
        self.e.run(event("Stop"))
        self.assertIsNone(self.e.recv())

    def test_no_dns_lookup_for_a_hostname(self):
        self.e.write_conf(addr="localhost", port=self.e.port)
        self.e.run(event("Stop"))
        self.assertIsNone(self.e.recv())

    def test_hmac_matches_the_hmac_module_for_any_key_length(self):
        for secret in ("0123456789abcdef", "k" * 63, "k" * 64, "k" * 65, "k" * 200):
            self.e.write_conf(secret=secret, port=self.e.port)
            self.e.run(event("Stop"))
            payload, mac, _ = parse(self.e.recv())
            self.assertEqual(mac, hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest(), len(secret))

    def test_cwd_with_escapes_and_unicode_is_hashed_not_sent(self):
        raw = b'{"session_id":"s","cwd":"C:\\\\Users\\\\\xd0\x9f\xd0\xb0\xd0\xbf\xd0\xba\xd0\xb0\\\"q","hook_event_name":"Stop"}'
        self.e.run(raw)
        dg = self.e.recv()
        self.assertIsNotNone(dg)
        self.assertNotIn(b"Users", dg)
        self.assertEqual(len(parse(dg)[2]["proj"]), 16)

    def test_lookalike_keys_cannot_spoof_the_fields(self):
        # nested keys, text that mimics a key, and a tool_input placed before the real fields
        cases = [
            (b'{"tool_input":{"tool_name":"Read","hook_event_name":"Stop"},"session_id":"s","cwd":"/w",'
             b'"hook_event_name":"PreToolUse","tool_name":"Write"}', "PreToolUse", "edit"),
            (b'{"session_id":"s","cwd":"/w","hook_event_name":"PreToolUse","tool_name":"Bash",'
             b'"tool_input":{"command":"x","tool_name":"Read"}}', "PreToolUse", "run"),
            (b'{"session_id":"s","cwd":"/w","hook_event_name":"UserPromptSubmit",'
             b'"prompt":"\\"hook_event_name\\":\\"Stop\\" and \\"tool_name\\":\\"Read\\""}', "UserPromptSubmit", None),
            (b'{"x":["a",{"hook_event_name":"Stop"}],"session_id":"s","cwd":"/w","hook_event_name":"SessionStart"}', "SessionStart", None),
            (b'{"a":"{ \\"unbalanced","session_id":"s","cwd":"/w","hook_event_name":"Stop"}', "Stop", None),
        ]
        for raw, want_ev, want_kind in cases:
            self.e.run(raw)
            dg = self.e.recv()
            self.assertIsNotNone(dg, raw)
            obj = parse(dg)[2]
            self.assertEqual((obj["ev"], obj["kind"]), (want_ev, want_kind), raw)
        # only a nested key and no top-level one: nothing is sent
        self.e.run(b'{"session_id":"s","cwd":"/w","tool_input":{"hook_event_name":"Stop"}}')
        self.assertIsNone(self.e.recv())

    # --- no files ---------------------------------------------------------
    def test_no_file_appears_on_disk(self):
        before = self.e.snapshot()
        for i in range(12):
            self.e.run(event("PreToolUse", tool_name="Edit", tool_input={"file_path": "x"}))
        self.e.run(b"garbage")
        self.e.run(event("Stop"), LIVE_OFFICE_CONFIG=os.path.join(self.e.dir, "missing.json"))
        self.assertEqual(self.e.snapshot(), before)
        self.assertFalse([d for d, _, _ in os.walk(os.path.dirname(HOOK)) if d.endswith("__pycache__")])

    def test_source_has_no_file_writes(self):
        src = open(HOOK, encoding="utf-8").read()
        for m in re.finditer(r"\bopen\(([^)]*)\)", src):
            self.assertIn('"rb"', m.group(1), "open() other than read-only: " + m.group(0))
        for banned in ("tempfile", "shutil", "makedirs", "mkdir", "os.remove", "os.rename", "os.system",
                       "subprocess", "print(", "sys.stdout.write", "sys.stderr.write", "urllib", "http."):
            self.assertNotIn(banned, src, banned)

    def test_secret_never_in_argv(self):
        src = open(HOOK, encoding="utf-8").read()
        self.assertNotIn("sys.argv", src)


class LatencyTests(unittest.TestCase):
    """p95 of the whole hook process (interpreter start included) with the service down.

    A busy machine adds scheduling noise to every process, the bare interpreter
    included, so the test takes up to BATCHES batches of N runs, interleaves a
    bare-interpreter run with every hook run, passes on the first batch whose
    p95 is under the limit, and prints every batch it took.
    """
    N = int(os.environ.get("LIVE_OFFICE_RUNS", "100"))
    BATCHES = int(os.environ.get("LIVE_OFFICE_BATCHES", "6"))

    def batch(self, env, payload):
        hook, bare = [], []
        for _ in range(self.N):
            hook.append(env.run(payload)[3])
            t = time.perf_counter()
            subprocess.run([sys.executable] + FLAGS + ["-c", "pass"], capture_output=True)
            bare.append((time.perf_counter() - t) * 1000)
        hook.sort()
        bare.sort()
        q = lambda xs, f: xs[min(len(xs) - 1, int(len(xs) * f))]
        return q(hook, 0.5), q(hook, 0.95), q(bare, 0.5), q(bare, 0.95)

    def check(self, label, env):
        payload = event("PreToolUse", tool_name="Edit", tool_input={"file_path": "x"})
        for _ in range(8):  # warm the file cache
            env.run(payload)
        best = None
        for i in range(self.BATCHES):
            med, p95, bmed, bp95 = self.batch(env, payload)
            print("\n  %-34s batch %d: hook median %.1f p95 %.1f ms | bare interpreter median %.1f p95 %.1f ms"
                  % (label, i + 1, med, p95, bmed, bp95))
            best = p95 if best is None else min(best, p95)
            if p95 < P95_LIMIT_MS:
                break
        self.assertLess(best, P95_LIMIT_MS, label)

    def test_p95_service_down_closed_port(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        s.close()  # nothing listens here any more
        e = Env(port=port)
        try:
            self.check("service down, closed port", e)
        finally:
            e.close()

    def test_p95_service_down_unreachable_address(self):
        e = Env(addr="192.0.2.1")  # TEST-NET-1: never routed
        try:
            self.check("service down, unreachable address", e)
        finally:
            e.close()


class SettingsTests(unittest.TestCase):
    GUARD = {"matcher": "Bash|Edit", "hooks": [{"type": "command", "command": "python3 /x/guard.py", "onFailure": "block", "timeout": 5}]}

    def run_merge(self, settings, *extra):
        d = tempfile.mkdtemp(prefix="lo-merge-")
        src, out = os.path.join(d, "settings.json"), os.path.join(d, "out.json")
        with open(src, "w") as f:
            json.dump(settings, f)
        before = open(src, "rb").read()
        p = subprocess.run([sys.executable, MERGE, "--settings", src, "--hook", "/opt/lo/live_office_hook.py",
                            "--out", out, *extra], capture_output=True, text=True)
        self.assertEqual(open(src, "rb").read(), before, "input must never change")
        return p, (json.load(open(out)) if p.returncode == 0 else None)

    def test_guard_stays_first(self):
        p, merged = self.run_merge({"hooks": {"PreToolUse": [self.GUARD]}, "permissions": {"allow": ["Read"]}})
        self.assertEqual(p.returncode, 0, p.stderr)
        pre = merged["hooks"]["PreToolUse"]
        self.assertEqual(pre[0], self.GUARD)
        self.assertIn("live_office_hook.py", pre[1]["hooks"][0]["command"])
        self.assertTrue(pre[1]["hooks"][0]["async"])
        self.assertEqual(merged["permissions"], {"allow": ["Read"]})
        for ev in ("SessionStart", "SessionEnd", "UserPromptSubmit", "PostToolUse", "Notification", "PermissionRequest",
                   "PreCompact", "Stop", "SubagentStart", "SubagentStop"):
            self.assertEqual(len(merged["hooks"][ev]), 1, ev)

    def test_codex_hooks_file(self):
        p, merged = self.run_merge({"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "notify.sh"}]}]}}, "--codex")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(set(merged["hooks"]), {"SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse",
                                                "PermissionRequest", "PreCompact", "Stop", "Interrupt", "SubagentStart", "SubagentStop"})
        self.assertEqual(merged["hooks"]["Stop"][0]["hooks"][0]["command"], "notify.sh")   # theirs first, ours after
        self.assertIn("live_office_hook.py", merged["hooks"]["Stop"][1]["hooks"][0]["command"])
        _, again = self.run_merge(merged, "--codex")
        self.assertEqual(again, merged)
        _, clean = self.run_merge(merged, "--codex", "--uninstall")
        self.assertEqual(clean, {"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "notify.sh"}]}]}})

    def test_other_clis_files(self):
        """Each CLI gets its own events and entry shape; theirs stay first; again changes nothing; uninstall leaves theirs."""
        theirs = {"hooks": [{"type": "command", "command": "notify.sh"}]}
        cases = {
            "gemini": ("BeforeTool", {"hooks": {"BeforeTool": [theirs]}, "ui": {"theme": "x"}}, lambda e: e["hooks"][0]["timeout"] == 3000 and "async" not in e["hooks"][0]),
            "qwen": ("PreToolUse", {"hooks": {"PreToolUse": [theirs]}}, lambda e: e["hooks"][0]["async"] is True),
            "crush": ("PreToolUse", {"hooks": {"PreToolUse": [{"name": "fmt", "command": "notify.sh"}]}}, lambda e: e == {"name": "live-office", "command": e["command"], "timeout": 3}),
            "copilot": ("PreToolUse", {}, lambda e: e["type"] == "command" and e["timeoutSec"] == 3 and "live_office_hook.py" in e["bash"]),
            "factory": ("PreToolUse", {"hooks": {"PreToolUse": [theirs]}}, lambda e: e["hooks"][0]["timeout"] == 3),
            "auggie": ("PreToolUse", {"hooks": {"PreToolUse": [theirs]}}, lambda e: e["hooks"][0]["timeout"] == 3000),
        }
        for cli, (pre, start, shape) in cases.items():
            p, merged = self.run_merge(start, "--cli", cli)
            self.assertEqual(p.returncode, 0, cli + p.stderr)
            entries = merged["hooks"][pre]
            self.assertTrue(shape(entries[-1]), cli)
            if start.get("hooks"):
                self.assertEqual(entries[0], start["hooks"][pre][0], cli)      # theirs first, ours after
            if cli == "copilot":
                self.assertEqual(merged["version"], 1)
            _, again = self.run_merge(merged, "--cli", cli)
            self.assertEqual(again, merged, cli)
            _, clean = self.run_merge(merged, "--cli", cli, "--uninstall")
            self.assertNotIn("live_office_hook.py", json.dumps(clean), cli)
            self.assertEqual(clean.get("hooks", {}), start.get("hooks", {}), cli)
        _, g = self.run_merge({}, "--cli", "gemini")
        self.assertEqual(set(g["hooks"]), {"SessionStart", "SessionEnd", "BeforeAgent", "BeforeTool", "AfterTool", "Notification", "PreCompress", "AfterAgent"})

    def test_guard_stays_first_in_gemini_before_tool(self):
        p, merged = self.run_merge({"hooks": {"BeforeTool": [self.GUARD]}}, "--cli", "gemini")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(merged["hooks"]["BeforeTool"][0], self.GUARD)
        other = {"hooks": [{"type": "command", "command": "echo hi"}]}
        p, _ = self.run_merge({"hooks": {"BeforeTool": [other, self.GUARD]}}, "--cli", "gemini")
        self.assertEqual(p.returncode, 2)

    def test_never_writes_the_settings_file_itself(self):
        d = tempfile.mkdtemp(prefix="lo-merge-")
        src = os.path.join(d, "settings.json")
        with open(src, "w") as f:
            json.dump({"hooks": {}}, f)
        before = open(src, "rb").read()
        p = subprocess.run([sys.executable, MERGE, "--settings", src, "--out", src, "--cli", "gemini"], capture_output=True, text=True)
        self.assertEqual(p.returncode, 2)
        self.assertIn("never edits in place", p.stderr)
        self.assertEqual(open(src, "rb").read(), before)

    def test_idempotent_and_uninstall(self):
        _, once = self.run_merge({"hooks": {"PreToolUse": [self.GUARD]}})
        _, twice = self.run_merge(once)
        self.assertEqual(once, twice)
        _, clean = self.run_merge(twice, "--uninstall")
        self.assertEqual(clean, {"hooks": {"PreToolUse": [self.GUARD]}})

    def test_refuses_when_guard_is_not_first(self):
        other = {"hooks": [{"type": "command", "command": "echo hi"}]}
        p, _ = self.run_merge({"hooks": {"PreToolUse": [other, self.GUARD]}})
        self.assertEqual(p.returncode, 2)
        ours = {"hooks": [{"type": "command", "command": "python3 /o/live_office_hook.py"}]}
        p, _ = self.run_merge({"hooks": {"PreToolUse": [ours, self.GUARD]}})
        self.assertEqual(p.returncode, 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
