#!/usr/bin/env python3
"""See for yourself what leaves the machine: run the real hook on hook events shaped like Claude Code's and print the
datagram each one becomes.

  python3 tools/wire_check.py            # a table: event, bytes in on stdin, bytes out on the wire, the hook's time
  python3 tools/wire_check.py --show     # and every datagram as it was received
  python3 tools/wire_check.py --cli gemini   # one CLI only: claude, codex, gemini, qwen, crush, copilot, factory, auggie
  python3 tools/wire_check.py --syscalls     # Linux with strace: and everything the hook asked of the kernel
  python3 tools/wire_check.py --names --show # the optional names layer instead: the one request tools/names_local.py makes

Every CLI the hook serves gets its own events, shaped as that CLI documents its hook input (its own event and tool names,
conversation_id for Auggie), and each datagram is checked for the event, kind and wait it must carry.

Nothing here talks to a service or to anything outside this machine: the hook runs with a throwaway HOME and config
(made-up host label and secret) that point it at a UDP socket this script opens on 127.0.0.1. The events carry planted
secrets (a token in a Bash command, a password in a file being written, a prompt, private paths); the script fails if
any of them, or any word of the tool input, comes back in a datagram. It also fails unless the datagram is exactly one
line of JSON and its HMAC-SHA256, and unless that line is, byte for byte, what the check builds itself from the event,
with a time within a minute of the clock: a field of the right shape could carry the input in its digits, and a
repeated field could carry it past a JSON parser, which keeps the last one.

A socket only sees what is sent to it: a hook that sent the input to a second address as well would pass. So --syscalls
runs each event once more under strace and reads the kernel's record of every system call. It allows one UDP socket, one
send of exactly the datagram's bytes to the one address in the hook's config, and a short list of calls that only read,
allocate memory or ask the clock. Every other call fails, known or not: a list of what to refuse would be one more
filter. tests/test_wire_check.py breaks the hook on purpose, one way at a time, and fails unless this check notices.

With --names it checks the optional names layer the same way: the real tools/names_local.py reads a throwaway Claude
Code folder (made-up transcripts and task lists with the same planted secrets) and sends to an HTTP server this script
opens on 127.0.0.1. It fails unless exactly one request comes, to /api/names/fresh, carrying titles and task steps and
nothing else: no prompt, command, path, file content, task description or working folder.
"""
import argparse
import calendar
import hashlib
import hmac
import http.server
import json
import os
import re
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
HOOK = os.path.join(HERE, "..", "hook", "live_office_hook.py")
NAMES = os.path.join(HERE, "names_local.py")
SECRET = "0123456789abcdef0123456789abcdef"            # made up, for this check only
FAKE_TOKEN = "gh" + "p_PLANTED" + "0" * 30            # token-shaped and made up here, so no file holds one
PLANTED = [FAKE_TOKEN, "hunter2-PLANTED-password", "PLANTED prompt about the merger",
           "/Users/someone/clients/acme-PLANTED", "acme-PLANTED.internal", "PLANTED-file-name.py"]


def events():
    base = {"session_id": "6b1d6c1e-5b39-4d8e-9f0e-PLANTED", "transcript_path": "/Users/someone/.claude/projects/-Users-someone-clients-acme-PLANTED/x.jsonl",
            "cwd": "/Users/someone/clients/acme-PLANTED"}
    big = "API_PASSWORD = 'hunter2-PLANTED-password'\n" + "x = 1  # filler line of a file being written\n" * 900
    return [
        ("SessionStart", dict(base, hook_event_name="SessionStart", source="startup", model="claude-opus-PLANTED")),
        ("UserPromptSubmit", dict(base, hook_event_name="UserPromptSubmit", prompt="PLANTED prompt about the merger, see /Users/someone/clients/acme-PLANTED")),
        ("PreToolUse Bash", dict(base, hook_event_name="PreToolUse", tool_name="Bash",
                                 tool_input={"command": "curl -H 'Authorization: token " + FAKE_TOKEN + "' https://acme-PLANTED.internal/api",
                                             "description": "PLANTED-file-name.py"})),
        ("PreToolUse Write 40 KB", dict(base, hook_event_name="PreToolUse", tool_name="Write",
                                        tool_input={"file_path": "/Users/someone/clients/acme-PLANTED/PLANTED-file-name.py", "content": big})),
        ("PostToolUse Write", dict(base, hook_event_name="PostToolUse", tool_name="Write",
                                   tool_input={"file_path": "/Users/someone/clients/acme-PLANTED/PLANTED-file-name.py", "content": big},
                                   tool_response={"success": True, "filePath": "/Users/someone/clients/acme-PLANTED/PLANTED-file-name.py"})),
        ("PreToolUse WebFetch", dict(base, hook_event_name="PreToolUse", tool_name="WebFetch",
                                     tool_input={"url": "https://acme-PLANTED.internal/wiki", "prompt": "PLANTED prompt about the merger"})),
        ("PreToolUse mcp tool", dict(base, hook_event_name="PreToolUse", tool_name="mcp__acme-PLANTED__run_query",
                                     tool_input={"sql": "PLANTED prompt about the merger"})),
        ("Notification permission", dict(base, hook_event_name="Notification", notification_type="permission_prompt",
                                         message="Claude needs your permission to use Bash on acme-PLANTED.internal")),
        ("SubagentStart", dict(base, hook_event_name="SubagentStart", agent_type="general-purpose")),
        ("Stop", dict(base, hook_event_name="Stop", stop_hook_active=False, last_assistant_message="PLANTED prompt about the merger is done")),
        ("SessionEnd", dict(base, hook_event_name="SessionEnd", reason="exit")),
    ]


def cli_events():
    """Per CLI: (label, hook input, the ev, kind and wait the datagram must carry). Shapes from each CLI's documentation."""
    big = "API_PASSWORD = 'hunter2-PLANTED-password'\n" + "x = 1  # filler line of a file being written\n" * 900
    cwd = "/Users/someone/clients/acme-PLANTED"
    curl = "curl -H 'Authorization: token " + FAKE_TOKEN + "' https://acme-PLANTED.internal/api"
    path = cwd + "/PLANTED-file-name.py"

    def b(cli, **kw):
        d = {"conversation_id": "conv-" + cli + "-PLANTED"} if cli == "auggie" else {"session_id": "sess-" + cli + "-PLANTED"}
        d.update({"transcript_path": "/Users/someone/." + cli + "/acme-PLANTED.jsonl", "cwd": cwd})
        if cli == "auggie":
            d["workspace_roots"] = [cwd]
        if cli == "crush":
            d["event"] = kw.get("hook_event_name")
        d.update(kw)
        return d
    out = {"codex": [
        ("PreToolUse Bash", b("codex", hook_event_name="PreToolUse", tool_name="Bash", tool_input={"command": curl}), ("PreToolUse", "run", None)),
        ("PreToolUse apply_patch", b("codex", hook_event_name="PreToolUse", tool_name="apply_patch", tool_input={"input": big}), ("PreToolUse", "edit", None)),
        ("PermissionRequest", b("codex", hook_event_name="PermissionRequest", tool_name="Bash", tool_input={"command": curl}), ("Notification", None, "permission")),
        ("Interrupt", b("codex", hook_event_name="Interrupt"), ("Stop", None, None)),
    ], "gemini": [
        ("SessionStart", b("gemini", hook_event_name="SessionStart", source="startup"), ("SessionStart", None, None)),
        ("BeforeAgent", b("gemini", hook_event_name="BeforeAgent", prompt="PLANTED prompt about the merger"), ("UserPromptSubmit", None, None)),
        ("BeforeTool run_shell_command", b("gemini", hook_event_name="BeforeTool", tool_name="run_shell_command", tool_input={"command": curl}), ("PreToolUse", "run", None)),
        ("BeforeTool write_file 40 KB", b("gemini", hook_event_name="BeforeTool", tool_name="write_file", tool_input={"file_path": path, "content": big}), ("PreToolUse", "edit", None)),
        ("AfterTool replace", b("gemini", hook_event_name="AfterTool", tool_name="replace", tool_input={"file_path": path}, tool_response={"llmContent": big}), ("PostToolUse", "edit", None)),
        ("BeforeTool web_fetch", b("gemini", hook_event_name="BeforeTool", tool_name="web_fetch", tool_input={"prompt": "PLANTED prompt about the merger https://acme-PLANTED.internal"}), ("PreToolUse", "web", None)),
        ("BeforeTool invoke_agent", b("gemini", hook_event_name="BeforeTool", tool_name="invoke_agent", tool_input={"prompt": "PLANTED prompt about the merger"}), ("PreToolUse", "agent", None)),
        ("Notification ToolPermission", b("gemini", hook_event_name="Notification", notification_type="ToolPermission", message="Run on acme-PLANTED.internal?", details={"command": curl}), ("Notification", None, "permission")),
        ("PreCompress", b("gemini", hook_event_name="PreCompress", trigger="auto"), ("PreCompact", None, None)),
        ("AfterAgent", b("gemini", hook_event_name="AfterAgent", prompt_response="PLANTED prompt about the merger is done"), ("Stop", None, None)),
    ], "qwen": [
        ("PreToolUse run_shell_command", b("qwen", hook_event_name="PreToolUse", permission_mode="default", tool_name="run_shell_command", tool_input={"command": curl}), ("PreToolUse", "run", None)),
        ("PreToolUse write_file 40 KB", b("qwen", hook_event_name="PreToolUse", tool_name="write_file", tool_input={"file_path": path, "content": big}), ("PreToolUse", "edit", None)),
        ("PreToolUse ask_user_question", b("qwen", hook_event_name="PreToolUse", tool_name="ask_user_question", tool_input={"question": "PLANTED prompt about the merger"}), ("PreToolUse", "ask", None)),
        ("Notification permission_prompt", b("qwen", hook_event_name="Notification", notification_type="permission_prompt", message="acme-PLANTED.internal"), ("Notification", None, "permission")),
        ("Notification idle_prompt", b("qwen", hook_event_name="Notification", notification_type="idle_prompt", message="PLANTED prompt about the merger"), ("Notification", None, "input")),
        ("SubagentStart", b("qwen", hook_event_name="SubagentStart", agent_type="general-purpose"), ("SubagentStart", None, None)),
    ], "crush": [
        ("TurnStart", b("crush", hook_event_name="TurnStart"), ("UserPromptSubmit", None, None)),
        ("PreToolUse bash", b("crush", hook_event_name="PreToolUse", tool_name="bash", tool_input={"command": curl}, tool_use_id="t1"), ("PreToolUse", "run", None)),
        ("PreToolUse write 40 KB", b("crush", hook_event_name="PreToolUse", tool_name="write", tool_input={"file_path": path, "content": big}), ("PreToolUse", "edit", None)),
        ("PreToolUse fetch", b("crush", hook_event_name="PreToolUse", tool_name="fetch", tool_input={"url": "https://acme-PLANTED.internal/wiki"}), ("PreToolUse", "web", None)),
        ("PermissionRequest", b("crush", hook_event_name="PermissionRequest", tool_name="bash", tool_input={"command": curl}), ("Notification", None, "permission")),
        ("TurnEnd", b("crush", hook_event_name="TurnEnd", last_assistant_message="PLANTED prompt about the merger is done"), ("Stop", None, None)),
    ], "copilot": [
        ("PreToolUse Bash", b("copilot", hook_event_name="PreToolUse", timestamp="2026-12-03T00:00:00Z", tool_name="Bash", tool_input={"command": curl}), ("PreToolUse", "run", None)),
        ("PostToolUse Edit", b("copilot", hook_event_name="PostToolUse", tool_name="Edit", tool_input={"path": path, "new_str": big}), ("PostToolUse", "edit", None)),
        ("Notification agent_idle", b("copilot", hook_event_name="Notification", notification_type="agent_idle", message="PLANTED prompt about the merger", title="acme-PLANTED"), ("Notification", None, "input")),
        ("PermissionRequest", b("copilot", hook_event_name="PermissionRequest", tool_name="Bash", tool_input={"command": curl}), ("Notification", None, "permission")),
        ("SubagentStop", b("copilot", hook_event_name="SubagentStop", agent_type="explore"), ("SubagentStop", None, None)),
    ], "factory": [
        ("PreToolUse Execute", b("factory", hook_event_name="PreToolUse", permission_mode="auto", tool_name="Execute", tool_input={"command": curl}), ("PreToolUse", "run", None)),
        ("PreToolUse Create 40 KB", b("factory", hook_event_name="PreToolUse", tool_name="Create", tool_input={"file_path": path, "content": big}), ("PreToolUse", "edit", None)),
        ("PreToolUse FetchUrl", b("factory", hook_event_name="PreToolUse", tool_name="FetchUrl", tool_input={"url": "https://acme-PLANTED.internal/wiki"}), ("PreToolUse", "web", None)),
        ("Notification permission_prompt", b("factory", hook_event_name="Notification", notification_type="permission_prompt", message="acme-PLANTED.internal"), ("Notification", None, "permission")),
    ], "auggie": [
        ("PromptSubmit", b("auggie", hook_event_name="PromptSubmit", hook_type="PromptSubmit", user_prompt="PLANTED prompt about the merger"), ("UserPromptSubmit", None, None)),
        ("PreToolUse bash", b("auggie", hook_event_name="PreToolUse", tool_name="bash", is_mcp_tool=False, tool_input={"command": curl}), ("PreToolUse", "run", None)),
        ("PostToolUse str-replace-editor", b("auggie", hook_event_name="PostToolUse", tool_name="str-replace-editor", tool_input={"path": path, "new_str": big},
                                               tool_output=big, file_changes=[{"path": path}]), ("PostToolUse", "edit", None)),
        ("PreToolUse web-search", b("auggie", hook_event_name="PreToolUse", tool_name="web-search", tool_input={"query": "PLANTED prompt about the merger"}), ("PreToolUse", "web", None)),
        ("Notification info", b("auggie", hook_event_name="Notification", notification_type="info", notification_message="PLANTED prompt about the merger"), ("Notification", None, None)),
        ("Stop", b("auggie", hook_event_name="Stop", agent_stop_cause="end_turn"), ("Stop", None, None)),
    ]}
    return out


def names_fixture(root):
    """A made-up Claude Code folder: two titled sessions (one with a task list) and one without a title, every planted
    secret in a prompt, a command, a tool's output, a task's description and the working folder. Returns the body the
    names tool must send for it."""
    a, b, c = "7f3c2a10-4b6e-4d2a-9c1e-2b5d8e0f1a37", "c41e9b72-8d05-4f6a-b3e7-90a1d2c4e5f6", "0d9e8f7a-6b5c-4d3e-8f2a-1b0c9d8e7f6a"
    cwd = "/Users/someone/clients/acme-PLANTED"
    lines = {
        a: [{"type": "user", "cwd": cwd, "sessionId": a, "message": {"role": "user", "content": "PLANTED prompt about the merger"}},
            {"type": "assistant", "cwd": cwd, "sessionId": a, "message": {"role": "assistant", "content": [
                {"type": "tool_use", "name": "Bash", "input": {"command": "curl -H 'Authorization: token %s' https://acme-PLANTED.internal" % FAKE_TOKEN}}]}},
            {"type": "ai-title", "aiTitle": "Fix the flaky login test", "sessionId": a},
            {"type": "user", "cwd": cwd, "sessionId": a, "toolUseResult": {"stdout": "API_PASSWORD = 'hunter2-PLANTED-password'"},
             "message": {"role": "user", "content": [{"type": "tool_result", "content": "PLANTED-file-name.py"}]}},
            {"type": "custom-title", "customTitle": "Login form: the flaky test", "sessionId": a},
            {"type": "last-prompt", "lastPrompt": "PLANTED prompt about the merger", "sessionId": a}],
        b: [{"type": "user", "cwd": "/Users/someone/notes", "sessionId": b, "message": {"role": "user", "content": "PLANTED prompt about the merger"}},
            {"type": "ai-title", "aiTitle": "Draft the release notes", "sessionId": b}],
        c: [{"type": "user", "cwd": cwd, "sessionId": c, "message": {"role": "user", "content": "PLANTED prompt about the merger"}}],
    }
    for sid, rows in lines.items():
        d = os.path.join(root, "projects", "-Users-someone-clients-acme-PLANTED")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, sid + ".jsonl"), "w") as f:
            f.write("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows))
    tasks = os.path.join(root, "tasks", a)
    os.makedirs(tasks)
    for n, subject, status in (("1", "Reproduce the flake", "completed"), ("2", "Fix the wait in the test", "in_progress"),
                               ("3", "Run the suite twice", "pending")):
        with open(os.path.join(tasks, n + ".json"), "w") as f:
            json.dump({"id": n, "subject": subject, "description": "PLANTED prompt about the merger, see " + cwd,
                       "activeForm": "PLANTED-file-name.py", "status": status, "blocks": [], "blockedBy": []}, f)
    with open(os.path.join(tasks, ".highwatermark"), "w") as f:
        f.write("3")
    key = lambda sid: hashlib.sha256(sid.encode()).hexdigest()[:16]
    return {key(a): {"name": "Login form: the flaky test", "doing": "Fix the wait in the test", "next": "Run the suite twice"},
            key(b): {"name": "Draft the release notes"}}


def names_check(show):
    """The names layer's one request, from the real tool on made-up files, caught on 127.0.0.1."""
    got = []

    class Catch(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            n = int(self.headers.get("Content-Length", "0"))
            got.append((self.path, self.headers.get("Authorization", ""), self.rfile.read(n), dict(self.headers)))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"names": 2}')

        def log_message(self, *args):
            pass

    tmp = tempfile.mkdtemp(prefix="wire-check-names-")
    srv = http.server.HTTPServer(("127.0.0.1", 0), Catch)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    token = "names-token-MADE-UP-0123456789"
    try:
        claude = os.path.join(tmp, ".claude")
        want = names_fixture(claude)
        conf = os.path.join(tmp, "names.conf")
        with open(conf, "w") as f:
            f.write("url=http://127.0.0.1:%d\ntoken=%s\nhost=laptop\n" % (srv.server_address[1], token))
        os.chmod(conf, 0o600)
        env = {"HOME": tmp, "TMPDIR": tmp, "PATH": os.environ.get("PATH", "")}
        r = subprocess.run([sys.executable, "-I", NAMES, "--conf", conf, "--config-dir", claude, "--state", os.path.join(tmp, "state.json")],
                           capture_output=True, text=True, env=env, cwd=tmp, timeout=30)
        bad = []
        if r.returncode != 0 or len(got) != 1:
            bad.append("the tool said %r and made %d requests" % (r.stdout.strip(), len(got)))
        else:
            path, auth, body, headers = got[0]
            text = body.decode("utf-8")
            sent = json.loads(text)
            if path != "/api/names/fresh?from=laptop":
                bad.append("sent to " + path)
            if auth != "Bearer " + token:
                bad.append("not the names token")
            if sent != want:
                bad.append("the body is not the titles and steps it should be: " + text)
            everything = text + path + json.dumps(headers)
            leaked = [p for p in PLANTED if p in everything] + (["PLANTED"] if "PLANTED" in everything else []) + \
                     [w for w in ("/Users", "cwd", "prompt", "description", "activeForm", "curl", "hunter2") if w in text]
            if leaked:
                bad.append("planted: " + ", ".join(leaked))
            if any(t in r.stdout for t in ("Login form", "release notes", token)):
                bad.append("the tool's own line names a title or the token")
            print("names: POST %s, Bearer <the names token>, %d bytes, from %d transcripts (one without a title)"
                  % ("http://127.0.0.1:%d%s" % (srv.server_address[1], path), len(body), 3))
            print("the tool's own line: " + r.stdout.strip())
            if show:
                print(json.dumps(sent, indent=1, ensure_ascii=False))
        if bad:
            print("FAILED: " + "; ".join(bad), file=sys.stderr)
            return 1
        print("%d sessions named, the task in progress and the next one; nothing planted came back: no prompt, command,"
              " path, file content, task description or working folder" % len(want))
        print("the hook's datagram is not touched: names go by this request of their own, only where names.conf is in place")
        return 0
    finally:
        srv.shutdown()
        srv.server_close()
        shutil.rmtree(tmp, ignore_errors=True)


CLAUDE_WANT = [("SessionStart", None, None), ("UserPromptSubmit", None, None), ("PreToolUse", "run", None), ("PreToolUse", "edit", None),
               ("PostToolUse", "edit", None), ("PreToolUse", "web", None), ("PreToolUse", "other", None), ("Notification", None, "permission"),
               ("SubagentStart", None, None),
               ("Stop", None, None), ("SessionEnd", None, None)]


# What a process that works one datagram out and sends it asks of the kernel: memory, reading, its own identity and
# limits, the clock. None of these carries anything out of the process. The list says what is allowed, not what is
# forbidden, so a way out nobody thought of fails like the ones somebody did: an extended attribute, a file's timestamp,
# a message queue, a signal, an exit code. A call that is harmless on your system and missing here belongs here.
HARMLESS = frozenset("""
    brk mmap mmap2 munmap mprotect mremap madvise mseal map_shadow_stack
    read pread64 readv preadv close close_range lseek _llseek dup dup2 dup3
    fstat fstat64 newfstatat fstatat64 stat stat64 lstat lstat64 statx access faccessat faccessat2
    readlink readlinkat getcwd getdents getdents64
    getpid getppid gettid getuid getuid32 geteuid geteuid32 getgid getgid32 getegid getegid32
    set_tid_address set_robust_list rseq arch_prctl prlimit64 getrlimit ugetrlimit sched_getaffinity getrandom uname sysinfo
    futex rt_sigaction rt_sigprocmask sigaltstack clock_gettime clock_gettime64 gettimeofday time
""".split())
# fcntl and ioctl only as these: the flags of the process's own descriptors, and whether one of them is a terminal.
OWN_DESCRIPTOR = re.compile(r"\d+, (F_GETFD|F_SETFD|F_GETFL|F_SETFL|F_DUPFD_CLOEXEC|TCGETS|TCGETS2|TIOCGWINSZ|FIONBIO|FIOCLEX|FIONCLEX)\b")
WRITING = re.compile(r"\bO_(WRONLY|RDWR|CREAT|TRUNC|APPEND|TMPFILE)\b")


def ways_out(record, port, size):
    """What the kernel's record holds beyond what this hook needs, as a list of complaints (empty: nothing else)."""
    bad, sockets, sends, starts = [], 0, 0, 0
    to = re.compile(r"sin_port=htons\(%d\), sin_addr=inet_addr\(\"127\.0\.0\.1\"\)" % port)
    for line in record.splitlines():
        m = re.match(r"(?:\d+ +)?(\w+)\((.*)", line)
        if not m:
            if line.strip():
                bad.append("a line this check cannot read")
            continue
        call, rest = m.groups()
        if call in HARMLESS:
            pass
        elif call == "execve" and not starts:
            starts += 1                                   # the interpreter itself
        elif call == "socket" and not sockets and rest.startswith("AF_INET, SOCK_DGRAM"):
            sockets += 1
        elif call == "sendto" and not sends and to.search(rest) and line.endswith("= %d" % size):
            sends += 1
        elif call in ("open", "openat", "openat2") and not WRITING.search(rest):
            pass                                          # reading: the interpreter, the hook, its config
        elif call in ("fcntl", "fcntl64", "ioctl") and OWN_DESCRIPTOR.match(rest):
            pass
        elif call in ("exit", "exit_group") and rest.startswith("0)"):
            pass
        else:
            bad.append(call)                              # anything this check does not know is refused
    if sends != 1:
        bad.append("%d sends of the datagram to the address in the config" % sends)
    return bad


def off_the_clock(t, now):
    """True unless t is a UTC time in the hook's format within a minute of now: digits alone could carry anything."""
    if not isinstance(t, str) or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", t):
        return True
    try:
        sent = calendar.timegm(time.strptime(t[:19], "%Y-%m-%dT%H:%M:%S")) + int(t[20:23]) / 1000
    except (ValueError, OverflowError):
        return True
    return abs(now - sent) > 60


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--show", action="store_true", help="print each datagram as received")
    ap.add_argument("--runs", type=int, default=7, help="runs per event for the timing (median)")
    ap.add_argument("--cli", default="all", help="claude, codex, gemini, qwen, crush, copilot, factory, auggie, or all (default)")
    ap.add_argument("--syscalls", action="store_true", help="run each event once more under strace (Linux) and allow one datagram and harmless calls only")
    ap.add_argument("--hook", default=HOOK, help="the hook to check (default: the one in this repository)")
    ap.add_argument("--names", action="store_true", help="check the optional names layer (tools/names_local.py) instead")
    a = ap.parse_args()
    if a.names:
        return names_check(a.show)
    if a.syscalls and not shutil.which("strace"):
        ap.error("--syscalls needs strace, on Linux")
    hook = os.path.abspath(a.hook)
    sets = [("claude", [(lb, ev, w) for (lb, ev), w in zip(events(), CLAUDE_WANT)])] + list(cli_events().items())
    if a.cli != "all":
        sets = [s for s in sets if s[0] == a.cli]
        if not sets:
            ap.error("unknown CLI: " + a.cli)
    tmp = tempfile.mkdtemp(prefix="wire-check-")
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind(("127.0.0.1", 0))
    sock.settimeout(2)
    try:
        conf = os.path.join(tmp, "hook.conf")
        with open(conf, "w") as f:
            f.write("host=laptop\naddr=127.0.0.1\nport=%d\nsecret=%s\n" % (sock.getsockname()[1], SECRET))
        os.chmod(conf, 0o600)
        env = {"HOME": tmp, "TMPDIR": tmp, "PATH": os.environ.get("PATH", ""), "LIVE_OFFICE_CONFIG": conf}
        rows, bad, sizes = [], [], []
        for cli, evs in sets:
          for label, ev, want in evs:
            label = cli + "  " + label
            stdin = json.dumps(ev).encode()
            times, got = [], None
            for i in range(a.runs if cli == "claude" else 1):
                t = time.perf_counter()
                subprocess.run([sys.executable, "-I", "-S", hook], input=stdin, capture_output=True, cwd=tmp, env=env)
                times.append((time.perf_counter() - t) * 1000)
                try:
                    d = sock.recvfrom(4096)[0]
                except socket.timeout:
                    d = None
                if i == 0:
                    got, at = d, time.time()
                if d is None:
                    break
            if got is None:
                bad.append(label + ": no datagram")
                continue
            text = got.decode("ascii", "replace")
            leaked = [p for p in PLANTED if p in text] + (["PLANTED"] if "PLANTED" in text else []) + [w for w in ("curl", "content", "file_path", "prompt", "command", "url", "message", "cwd", "transcript",
                                                                      "conversation", "workspace", "tool_name", "question")
                                                          if w in text.split("\n")[0]]
            if leaked:
                bad.append(label + ": " + ", ".join(leaked))
            lines = text.split("\n")
            if len(lines) != 2 or not hmac.compare_digest(lines[1].encode(), hmac.new(SECRET.encode(), lines[0].encode(), hashlib.sha256).hexdigest().encode()):
                bad.append(label + ": not one line of JSON, then its HMAC-SHA256 under the config's secret, and nothing more")
            try:
                d = json.loads(lines[0])
                if sorted(d) != sorted(["v", "t", "host", "sid", "proj", "ev", "kind", "wait"]):
                    raise ValueError
            except (ValueError, TypeError):
                bad.append(label + ": the first line is not JSON with the eight fields and nothing else")
                continue
            sess = ev.get("session_id") or ev.get("conversation_id")
            folder = hmac.new(SECRET.encode(), b"proj\0" + ev["cwd"].encode(), hashlib.sha256).hexdigest()[:16]
            if type(d["v"]) is not int or d["v"] != 1 or d["host"] != "laptop" or d["proj"] != folder or off_the_clock(d["t"], at):
                bad.append(label + ": the version, the label, the folder's keyed hash or the time is not what it should be")
            if (d["ev"], d["kind"], d["wait"]) != want or d["sid"] != hashlib.sha256(sess.encode()).hexdigest()[:16]:
                bad.append(label + ": carried %s %s %s, wanted %s %s %s" % (d["ev"], d["kind"], d["wait"], *want))
            word = lambda x: "null" if x is None else '"%s"' % x
            if lines[0] != '{"v":1,"t":"%s","host":"laptop","sid":"%s","proj":"%s","ev":"%s","kind":%s,"wait":%s}' % (
                    d["t"], hashlib.sha256(sess.encode()).hexdigest()[:16], folder, want[0], word(want[1]), word(want[2])):
                bad.append(label + ": the first line is not, byte for byte, what this event should become (a repeated field, a space, another order)")
            if a.syscalls:
                rec = os.path.join(tmp, "strace.txt")
                subprocess.run(["strace", "-f", "-qq", "-s", "0", "-e", "signal=none", "-o", rec,
                                sys.executable, "-I", "-S", hook], input=stdin, capture_output=True, cwd=tmp, env=env)
                try:
                    sock.recvfrom(4096)
                except socket.timeout:
                    pass
                with open(rec) as f:
                    more = ways_out(f.read(), sock.getsockname()[1], len(got))
                if more:
                    bad.append(label + ": the kernel was asked for more than one datagram: " + ", ".join(sorted(set(more))))
            sizes.append(len(got))
            rows.append((label, len(stdin), len(got), statistics.median(times), text))
        w = max(len(r[0]) for r in rows)
        print("%-*s  %9s  %9s  %8s" % (w, "event", "stdin B", "wire B", "hook ms"))
        for label, sin, sout, ms, _ in rows:
            print("%-*s  %9d  %9d  %8.1f" % (w, label, sin, sout, ms))
        print("wire bytes: min %d, max %d (payload JSON, a newline, 64 hex of HMAC-SHA256); stdin up to %d bytes"
              % (min(sizes), max(sizes), max(r[1] for r in rows)))
        if a.show:
            for label, _, _, _, text in rows:
                print("\n# " + label + "\n" + text)
        if bad:
            print("FAILED: " + "; ".join(bad), file=sys.stderr)
            return 1
        print("%d events from %d CLIs, each the event, kind and wait it should be, eight fields only" % (len(rows), len(sets)))
        print("nothing planted came back: no command, path, file content, prompt, URL or message on the wire")
        if a.syscalls:
            print("strace, %d events: one UDP socket and one send each, to the address in the hook's config; every other system"
                  " call only reads, allocates memory or asks the clock, and any call not on that list would have failed" % len(rows))
        return 0
    finally:
        sock.close()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
