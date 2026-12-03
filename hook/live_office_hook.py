#!/usr/bin/env python3
"""Live Office hook, event schema v1 (see SCHEMA.md).

Reads one Claude Code hook event on stdin and sends ONE tiny anonymous UDP
datagram to the office service. It never waits for the service, never prints,
never writes a file and always exits 0.

What leaves the machine: a timestamp, a host label from the config, a hash of
the session id, a keyed hash of the working folder (HMAC with the shared secret,
so nobody who sniffs the datagram can brute-force a path), the event name, a coarse kind
taken only from the tool NAME, and a wait flag. Nothing from tool_input, no
commands, paths, file names, prompts, titles or message texts.

Config (read-only here, mode 600): ~/.config/live-office/hook.conf
(Windows: %APPDATA%\\live-office\\hook.conf), or the file named by
LIVE_OFFICE_CONFIG. Plain key=value lines, no JSON, so the hook starts fast:
    host=<label: letters, digits, - _ .>
    addr=<IP literal of the office service>
    port=9998
    secret=<hex, 16 characters or more>
The datagram is  <payload json> "\\n" <hex HMAC-SHA256 of the payload>.

Start-up cost is the whole budget (an interpreter starts in 10-20 ms), so only
built-in modules are imported: _socket, _sha2 (or _sha256 / hashlib on older
Pythons), time, os. HMAC is the plain RFC 2104 construction, checked against
the hmac module in the tests.
"""
import sys

sys.dont_write_bytecode = True

# Hook event -> schema ev. UserPromptSubmit and PreCompact are the additive v1
# values: the session is thinking before its first tool call; it is compacting its
# context. PermissionRequest (Claude Code, and Codex, which has no Notification)
# is sent as a Notification with wait "permission"; Codex's Interrupt as a Stop.
# Codex runs the same hook from ~/.codex/hooks.json: its input has the same
# top-level fields (hook_event_name, session_id, cwd, tool_name). So do Gemini CLI,
# Qwen Code, Crush, Copilot CLI (with its PascalCase event names), Factory Droid
# and Auggie (conversation_id for the session); their own event names map below.
EVENTS = {
    "SessionStart": "SessionStart",
    "SessionEnd": "SessionEnd",
    "PreToolUse": "PreToolUse",
    "PostToolUse": "PostToolUse",
    "PostToolUseFailure": "PostToolUse",
    "Notification": "Notification",
    "Stop": "Stop",
    "StopFailure": "Stop",
    "SubagentStart": "SubagentStart",
    "SubagentStop": "SubagentStop",
    "UserPromptSubmit": "UserPromptSubmit",
    "PermissionRequest": "Notification",
    "PreCompact": "PreCompact",
    "Interrupt": "Stop",
    # Gemini CLI
    "BeforeTool": "PreToolUse",
    "AfterTool": "PostToolUse",
    "BeforeAgent": "UserPromptSubmit",
    "AfterAgent": "Stop",
    "PreCompress": "PreCompact",
    # Crush
    "TurnStart": "UserPromptSubmit",
    "TurnEnd": "Stop",
    # Auggie
    "PromptSubmit": "UserPromptSubmit",
}
TOOL_EVENTS = ("PreToolUse", "PostToolUse")

KIND_BY_NAME = {
    "Edit": "edit", "Write": "edit", "MultiEdit": "edit", "NotebookEdit": "edit", "apply_patch": "edit",
    "Bash": "run", "PowerShell": "run",
    "WebFetch": "web", "WebSearch": "web",
    "Read": "read", "Grep": "read", "Glob": "read",
    "Agent": "agent", "Task": "agent",
    "AskUserQuestion": "ask",
}
# the other CLIs' own tool names, lower case without - and _ (run_shell_command -> runshellcommand)
KIND_BY_LOOSE = {
    "edit": "edit", "write": "edit", "writefile": "edit", "replace": "edit", "multiedit": "edit", "notebookedit": "edit",
    "create": "edit", "applypatch": "edit", "strreplaceeditor": "edit", "savefile": "edit",
    "bash": "run", "shell": "run", "runshellcommand": "run", "exec": "run", "execute": "run", "powershell": "run", "launchprocess": "run",
    "read": "read", "readfile": "read", "readmanyfiles": "read", "view": "read", "glob": "read", "grep": "read", "grepsearch": "read",
    "ls": "read", "listdirectory": "read", "find": "read", "lsp": "read", "codebaseretrieval": "read",
    "webfetch": "web", "fetch": "web", "fetchurl": "web", "agenticfetch": "web", "websearch": "web", "googlewebsearch": "web",
    "agent": "agent", "task": "agent", "invokeagent": "agent", "agentdispatch": "agent",
    "askuser": "ask", "askuserquestion": "ask", "question": "ask",
}
BROWSER_PREFIXES = ("mcp__Claude_Browser__", "mcp__claude-in-chrome__")

WAIT_BY_TYPE = {
    "permission_prompt": "permission",
    "idle_prompt": "input",
    "elicitation_dialog": "input",
    "elicitation_url_dialog": "input",
    "agent_needs_input": "input",
    "ToolPermission": "permission",   # Gemini CLI
    "agent_idle": "input",            # Copilot CLI
}

HEAD_LIMIT = 8192               # where the top-level keys sit
DRAIN_LIMIT = 16 * 1024 * 1024  # never read more than this from stdin
LABEL_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_."


def kind_of(tool_name):
    if not tool_name:
        return "other"
    k = KIND_BY_NAME.get(tool_name)
    if k:
        return k
    if tool_name.startswith(BROWSER_PREFIXES):
        return "browser"
    return KIND_BY_LOOSE.get(tool_name.lower().replace("_", "").replace("-", ""), "other")


def top_level(head, end):
    """True when position `end` of the head is a key position at depth 1 and outside any string."""
    depth, in_str, esc = 0, False, False
    for ch in head[:end]:
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
        elif ch == "{" or ch == "[":
            depth += 1
        elif ch == "}" or ch == "]":
            depth -= 1
    return depth == 1 and not in_str


def field(head, key):
    """The top-level  "key":"value"  string of the head (depth 1, not inside a string), or None.

    Claude Code writes the identifying fields (session_id, cwd, hook_event_name,
    tool_name) before any free text, so the first 8 KiB is enough. A key of the
    same name nested inside tool_input, or text that merely looks like one, is
    skipped by the depth and string tracking.
    """
    needle = '"%s":' % key
    start = 0
    while True:
        i = head.find(needle, start)
        if i < 0:
            return None
        if top_level(head, i):
            break
        start = i + 1
    i += len(needle)
    if head[i:i + 1] == " ":
        i += 1
    if head[i:i + 1] != '"':
        return None
    i += 1
    j = i
    while True:
        k = head.find('"', j)
        if k < 0 or k - i > 4096:
            return None
        n = 0
        while k - 1 - n >= i and head[k - 1 - n] == "\\":
            n += 1
        if n % 2 == 0:
            return head[i:k]
        j = k + 1


def read_head():
    """First HEAD_LIMIT bytes of stdin; the rest is drained so the writer never sees a broken pipe."""
    stream = sys.stdin.buffer
    head = stream.read(HEAD_LIMIT)
    if not head:
        return b""
    drained = len(head)
    while len(head) == HEAD_LIMIT and drained < DRAIN_LIMIT:
        chunk = stream.read(65536)
        if not chunk:
            break
        drained += len(chunk)
    return head


def config_path():
    import os
    p = os.environ.get("LIVE_OFFICE_CONFIG")
    if p:
        return p
    if os.name == "nt":
        base = os.environ.get("APPDATA") or os.path.expanduser("~")
        return os.path.join(base, "live-office", "hook.conf")
    return os.path.join(os.path.expanduser("~"), ".config", "live-office", "hook.conf")


def load_config():
    import os
    path = config_path()
    st = os.stat(path)
    if os.name != "nt" and (st.st_mode & 0o077):
        return None  # secret readable by others: do not use it
    with open(path, "rb") as f:
        text = f.read(4096).decode("utf-8", "replace")
    cfg = {}
    for line in text.splitlines():
        k, sep, v = line.partition("=")
        if sep:
            cfg[k.strip()] = v.strip()
    host, addr, secret = cfg.get("host", ""), cfg.get("addr", ""), cfg.get("secret", "")
    port = int(cfg.get("port", "0"))
    if not (host and all(c in LABEL_CHARS for c in host) and addr and 0 < port < 65536 and len(secret) >= 16):
        return None
    return host, addr, port, secret


def sha256_func():
    try:
        from _sha2 import sha256  # Python 3.12+
        return sha256
    except ImportError:
        pass
    try:
        from _sha256 import sha256  # Python 3.5-3.11
        return sha256
    except ImportError:
        from hashlib import sha256
        return sha256


def hmac_sha256_hex(sha256, key, msg):
    if len(key) > 64:
        key = sha256(key).digest()
    key = key.ljust(64, b"\0")
    inner = sha256(bytes(b ^ 0x36 for b in key) + msg).digest()
    return sha256(bytes(b ^ 0x5C for b in key) + inner).hexdigest()


def run():
    import os
    import time
    import _socket

    head = read_head().decode("utf-8", "replace")
    if not head:
        return
    hook_ev = field(head, "hook_event_name")
    ev = EVENTS.get(hook_ev) if hook_ev else None
    if ev is None:
        return

    session = os.environ.get("CLAUDE_CODE_HOST_SESSION_ID") or field(head, "session_id") or field(head, "conversation_id")
    if not session:
        return
    cwd = (field(head, "cwd") or "").replace("\\\\", "\\")

    cfg = load_config()
    if cfg is None:
        return
    host, addr, port, secret = cfg

    kind = wait = None
    if ev in TOOL_EVENTS:
        kind = kind_of(field(head, "tool_name"))
    elif hook_ev == "PermissionRequest":
        wait = "permission"
    elif ev == "Notification":
        wait = WAIT_BY_TYPE.get(field(head, "notification_type") or "")

    sha256 = sha256_func()
    now = time.time()
    t = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(now)) + ".%03dZ" % int((now % 1) * 1000)
    payload = ('{"v":1,"t":"%s","host":"%s","sid":"%s","proj":"%s","ev":"%s","kind":%s,"wait":%s}' % (
        t, host,
        sha256(session.encode("utf-8")).hexdigest()[:16],
        hmac_sha256_hex(sha256, secret.encode("utf-8"), b"proj\0" + cwd.encode("utf-8"))[:16] if cwd else "",
        ev,
        '"%s"' % kind if kind else "null",
        '"%s"' % wait if wait else "null",
    )).encode("ascii")
    mac = hmac_sha256_hex(sha256, secret.encode("utf-8"), payload).encode("ascii")

    family = _socket.AF_INET6 if ":" in addr else _socket.AF_INET
    _socket.inet_pton(family, addr)  # an IP literal only: never a DNS lookup
    s = _socket.socket(family, _socket.SOCK_DGRAM)
    try:
        s.setblocking(False)
        s.sendto(payload + b"\n" + mac, (addr, port))
    finally:
        s.close()


def main():
    try:
        run()
    except BaseException:
        pass
    sys.exit(0)


if __name__ == "__main__":
    main()
