#!/usr/bin/env python3
"""Prepare the Live Office hook for this machine: every file it needs, in one folder, for you to read and put in place.

    python3 hook/install.py --conf hook.conf                     # Claude Code
    docker compose run --rm -T init hook --host laptop | python3 hook/install.py --conf - --cli claude,codex
    python3 hook/install.py --conf hook.conf --cli gemini --out ~/live-office-install

It changes nothing outside --out (default ./live-office-install): no settings file is edited, nothing is copied into
your home folder, nothing is started. In --out it writes

    live_office_hook.py          the hook, a copy of hook/live_office_hook.py
    hook.conf                    host, addr, port, secret (mode 600: the secret signs this machine's datagrams)
    <cli>.<settings file name>   each CLI's settings with the hook's entries added, written by hook/merge_settings.py
                                 from your current file (or from {} when there is none); your file is only read
    INSTALL.txt                  the commands that put them in place, to run after you have looked at the diff

--cli takes any of: claude, codex, gemini, qwen, crush, copilot, factory, auggie (comma-separated). The hook sends
eight fields and nothing from a tool's input (SCHEMA.md); python3 tools/wire_check.py shows it on your machine.
Standard library only.
"""
import argparse
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
HOME_HOOK = "~/.local/share/live-office/live_office_hook.py"
HOME_CONF = "~/.config/live-office/hook.conf"
SETTINGS = {                                   # where each CLI reads its hooks (hook/merge_settings.py has the sources)
    "claude": "~/.claude/settings.json",
    "codex": "~/.codex/hooks.json",
    "gemini": "~/.gemini/settings.json",
    "qwen": "~/.qwen/settings.json",
    "crush": "~/.config/crush/crush.json",
    "copilot": "~/.copilot/hooks/live-office.json",
    "factory": "~/.factory/settings.json",
    "auggie": "~/.augment/settings.json",
}
KEYS = {
    "host": re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,31}"),
    "addr": re.compile(r"[0-9.]{7,15}|[0-9A-Fa-f:]{2,39}"),
    "port": re.compile(r"[0-9]{1,5}"),
    "secret": re.compile(r"[0-9a-fA-F]{16,128}"),
}


def read_conf(path):
    text = sys.stdin.read() if path == "-" else open(os.path.expanduser(path), encoding="utf-8").read()
    conf = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        k, sep, v = line.partition("=")
        if not sep or k.strip() not in KEYS:
            sys.exit("hook.conf: only host=, addr=, port= and secret= lines (got a line starting %r)" % line[:12])
        conf[k.strip()] = v.strip()
    for k, rx in KEYS.items():
        if k not in conf:
            sys.exit("hook.conf: %s= is missing" % k)
        if not rx.fullmatch(conf[k]):
            sys.exit("hook.conf: %s= is not in its form (host: a label; addr: an IP literal; port: digits; secret: hex, 16+)" % k)
    return conf


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--conf", required=True, help="a hook.conf, or - to read it on stdin")
    ap.add_argument("--cli", default="claude", help="comma-separated: " + ", ".join(SETTINGS))
    ap.add_argument("--out", default="live-office-install")
    ap.add_argument("--python", default="python3", help="the interpreter the CLI starts the hook with")
    a = ap.parse_args()

    clis = [c.strip() for c in a.cli.split(",") if c.strip()]
    unknown = [c for c in clis if c not in SETTINGS]
    if unknown or not clis:
        sys.exit("--cli: %s; known: %s" % (", ".join(unknown) or "none given", ", ".join(SETTINGS)))
    conf = read_conf(a.conf)
    out = os.path.abspath(os.path.expanduser(a.out))
    os.makedirs(out, mode=0o700, exist_ok=True)

    shutil.copyfile(os.path.join(HERE, "live_office_hook.py"), os.path.join(out, "live_office_hook.py"))
    fd = os.open(os.path.join(out, "hook.conf"), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write("".join("%s=%s\n" % (k, conf[k]) for k in KEYS))
    os.chmod(os.path.join(out, "hook.conf"), 0o600)

    steps = [
        "# Live Office hook for %s, prepared in %s" % (conf["host"], out),
        "mkdir -p %s %s" % (os.path.dirname(HOME_HOOK), os.path.dirname(HOME_CONF)),
        "install -m 644 %s %s" % (shlex.quote(os.path.join(out, "live_office_hook.py")), HOME_HOOK),
        "install -m 600 %s %s" % (shlex.quote(os.path.join(out, "hook.conf")), HOME_CONF),
    ]
    for cli in clis:
        src = os.path.expanduser(SETTINGS[cli])
        dst = os.path.join(out, "%s.%s" % (cli, os.path.basename(src)))
        tmp = None
        if not os.path.exists(src):
            tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
            tmp.write("{}\n")
            tmp.close()
        try:
            r = subprocess.run([sys.executable, "-I", os.path.join(HERE, "merge_settings.py"), "--cli", cli,
                                "--settings", tmp.name if tmp else src, "--hook", HOME_HOOK, "--python", a.python,
                                "--out", dst], capture_output=True, text=True)
        finally:
            if tmp:
                os.unlink(tmp.name)
        if r.returncode != 0:
            sys.exit("%s: merge_settings.py refused: %s" % (cli, (r.stderr or r.stdout).strip()))
        if tmp:
            steps += ["mkdir -p %s" % os.path.dirname(SETTINGS[cli]), "cp %s %s" % (shlex.quote(dst), SETTINGS[cli])]
        else:
            steps += ["diff -u %s %s" % (SETTINGS[cli], shlex.quote(dst)),
                      "cp %s %s.before-live-office && cp %s %s" % (SETTINGS[cli], SETTINGS[cli], shlex.quote(dst), SETTINGS[cli])]
        if cli == "codex":
            steps.append("# Codex asks once to trust a new hook: open /hooks in Codex and allow it")
    steps += ["# check what leaves this machine, with planted secrets that must never come back:",
              "python3 tools/wire_check.py --show"]
    with open(os.path.join(out, "INSTALL.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(steps) + "\n")
    print("\n".join(steps))
    print("\nNothing outside %s was changed. Read the diff, then run the lines above (also in INSTALL.txt)." % out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
