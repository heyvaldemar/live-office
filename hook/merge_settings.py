#!/usr/bin/env python3
"""Prepare the Claude Code settings.json entries for the Live Office hook.

It READS a settings file and WRITES a different file (or stdout): it never
edits the input in place. The owner of the settings reviews the result and
copies it over. It refuses to produce anything where the guard hook is not
first in PreToolUse, because the guard must keep running first and fail closed.

  merge_settings.py --settings ~/.claude/settings.json --hook ~/.local/share/live-office/live_office_hook.py --out settings.merged.json
  merge_settings.py --settings ... --uninstall --out settings.clean.json
  merge_settings.py --codex --settings ~/.codex/hooks.json --out hooks.merged.json   (Codex: the same hook, its own events)
  merge_settings.py --cli gemini --settings ~/.gemini/settings.json --out settings.merged.json
      --cli: claude (the default), codex, gemini (~/.gemini/settings.json), qwen (~/.qwen/settings.json),
      crush (~/.config/crush/crush.json), copilot (~/.copilot/hooks/live-office.json, a file of its own: start from {}),
      factory (~/.factory/settings.json), auggie (~/.augment/settings.json). Each gets its own event names, entry
      shape and timeout unit, from that CLI's documentation (docs/competitors.md has the links and dates).

Idempotent: running it again changes nothing. --uninstall removes only the
entries whose command names live_office_hook.py.
"""
import argparse
import copy
import json
import os
import shlex
import sys

MARKER = "live_office_hook.py"
GUARD_MARKER = "guard.py"
EVENTS = [
    "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse",
    "Notification", "PermissionRequest", "PreCompact", "Stop", "SubagentStart", "SubagentStop",
]
# Codex reads ~/.codex/hooks.json (the same "hooks" shape); it has no Notification, PermissionRequest is its wait,
# and an Interrupt ends a turn. Codex asks to trust a new hook once, in /hooks.
CODEX_EVENTS = [
    "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest",
    "PreCompact", "Stop", "Interrupt", "SubagentStart", "SubagentStop",
]


# The other CLIs, each with the events it fires, the event before a tool runs (where a guard must stay first), and its
# own entry shape. Read in each CLI's documentation or source on 2026-12-03 (docs/competitors.md).
#   Gemini CLI: settings.json "hooks", nested entries, timeout in ms; it waits for the hook (about 15 ms).
#   Qwen Code: Claude's shape and names; "async": true runs it in the background.
#   Crush: crush.json "hooks", flat entries ({"name", "command", "timeout"}), timeout in seconds.
#   Copilot CLI: a hooks file {"version": 1, "hooks": ...}; PascalCase event names give Claude's input fields; "bash", "timeoutSec".
#   Factory Droid: Claude's shape (Execute, Create, FetchUrl are its tool names).
#   Auggie: Claude's shape, timeout in ms; conversation_id is its session id.
CLIS = {
    "claude": {"events": EVENTS, "pre": "PreToolUse"},
    "codex": {"events": CODEX_EVENTS, "pre": "PreToolUse"},
    "gemini": {"events": ["SessionStart", "SessionEnd", "BeforeAgent", "BeforeTool", "AfterTool", "Notification", "PreCompress", "AfterAgent"],
               "pre": "BeforeTool", "timeout": 3000},
    "qwen": {"events": EVENTS, "pre": "PreToolUse"},
    "crush": {"events": ["SessionStart", "SessionEnd", "TurnStart", "PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest",
                         "PreCompact", "TurnEnd", "Interrupt", "StopFailure"], "pre": "PreToolUse", "flat": True},
    "copilot": {"events": ["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Notification",
                           "PermissionRequest", "PreCompact", "Stop", "SubagentStart", "SubagentStop"], "pre": "PreToolUse", "copilot": True},
    "factory": {"events": ["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "PreCompact", "Stop",
                           "SubagentStop"], "pre": "PreToolUse"},
    "auggie": {"events": ["SessionStart", "SessionEnd", "PromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop"], "pre": "PreToolUse",
               "timeout": 3000},
}


def commands_of(entry):
    hs = entry.get("hooks")
    out = [h.get("command") or h.get("bash") or "" for h in hs if isinstance(h, dict)] if isinstance(hs, list) else []
    return out + [entry.get("command") or entry.get("bash") or ""]   # a flat entry (Crush) carries its command itself


def is_ours(entry):
    return any(MARKER in c for c in commands_of(entry))


def is_guard(entry):
    return any(GUARD_MARKER in c for c in commands_of(entry))


def make_entry(command, cli="claude"):
    # No matcher: matches every tool. async: Claude Code (and Qwen Code) start the process and go on.
    if cli in ("claude", "codex", "qwen"):
        return {"hooks": [{"type": "command", "command": command, "async": True, "timeout": 3}]}
    if CLIS[cli].get("flat"):
        return {"name": "live-office", "command": command, "timeout": 3}
    if CLIS[cli].get("copilot"):
        return {"type": "command", "bash": command, "timeoutSec": 3}
    return {"hooks": [{"type": "command", "command": command, "timeout": CLIS[cli].get("timeout", 3)}]}


def build_command(python, hook_path):
    return "%s -I -S %s 2>/dev/null || true" % (python, shlex.quote(hook_path))


def merge(settings, command, uninstall=False, events=None, cli="claude"):
    out = copy.deepcopy(settings)
    if CLIS[cli].get("copilot") and not uninstall:
        out.setdefault("version", 1)
    hooks = out.setdefault("hooks", {})
    for ev in sorted(set(events or EVENTS) | {k for k, v in hooks.items() if isinstance(v, list) and any(is_ours(e) for e in v)},
                     key=lambda k: (events or EVENTS).index(k) if k in (events or EVENTS) else 99):
        entries = [e for e in hooks.get(ev, []) if not is_ours(e)]
        if not uninstall and ev in (events or EVENTS):
            entries.append(make_entry(command, cli))  # always after what is already there
        if entries:
            hooks[ev] = entries
        elif ev in hooks:
            del hooks[ev]
    if not hooks:
        del out["hooks"]
    return out


def check_guard_first(settings, pre="PreToolUse"):
    """Raise ValueError unless every guard entry of the before-a-tool event sits before ours."""
    entries = (settings.get("hooks") or {}).get(pre, [])
    guard_at = [i for i, e in enumerate(entries) if is_guard(e)]
    ours_at = [i for i, e in enumerate(entries) if is_ours(e)]
    if guard_at and ours_at and max(guard_at) > min(ours_at):
        raise ValueError("a guard entry comes after the Live Office hook in %s" % pre)
    if guard_at and guard_at[0] != 0:
        raise ValueError("the guard entry is not first in %s" % pre)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--settings", required=True, help="settings.json to read (never modified)")
    ap.add_argument("--hook", default="~/.local/share/live-office/live_office_hook.py")
    ap.add_argument("--python", default="python3")
    ap.add_argument("--out", help="where to write the merged JSON (default: stdout)")
    ap.add_argument("--uninstall", action="store_true")
    ap.add_argument("--codex", action="store_true", help="the file is Codex's hooks.json: Codex's events (= --cli codex)")
    ap.add_argument("--cli", choices=sorted(CLIS), default=None, help="which CLI's file this is (default claude)")
    a = ap.parse_args(argv)
    cli = a.cli or ("codex" if a.codex else "claude")
    if a.out and os.path.exists(a.out) and os.path.samefile(a.out, os.path.expanduser(a.settings)):
        raise ValueError("--out is the settings file itself: this tool never edits in place")

    with open(os.path.expanduser(a.settings), "r", encoding="utf-8") as f:
        settings = json.load(f)
    pre = CLIS[cli]["pre"]
    check_guard_first(settings, pre)  # refuse to start from a broken order
    merged = merge(settings, build_command(a.python, os.path.expanduser(a.hook)), a.uninstall, CLIS[cli]["events"], cli)
    check_guard_first(merged, pre)
    text = json.dumps(merged, indent=2, ensure_ascii=False) + "\n"
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except ValueError as exc:
        sys.stderr.write("refused: %s\n" % exc)
        sys.exit(2)
