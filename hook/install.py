#!/usr/bin/env python3
"""Prepare the Live Office hook for this machine: every file it needs, in one folder, for you to read and put in place.

    python3 hook/install.py --conf hook.conf                     # Claude Code
    docker compose run --rm -T init hook --host laptop | python3 hook/install.py --conf - --cli claude,codex
    python3 hook/install.py --conf hook.conf --cli gemini --out ~/live-office-install
    docker compose run --rm -T init names --host laptop | python3 hook/install.py --names -     # optional, off by default

It changes nothing outside --out (default ./live-office-install): no settings file is edited, nothing is copied into
your home folder, nothing is started. In --out it writes

    live_office_hook.py          the hook, a copy of hook/live_office_hook.py
    hook.conf                    host, addr, port, secret (mode 600: the secret signs this machine's datagrams)
    <cli>.<settings file name>   each CLI's settings with the hook's entries added, written by hook/merge_settings.py
                                 from your current file (or from {} when there is none); your file is only read
    INSTALL.txt                  the commands that put them in place, to run after you have looked at the diff

Names on the screen are a step of their own, off unless you give --names (a names.conf, or - for stdin): then it also
writes names_local.py (a copy of tools/names_local.py), names.conf (mode 600: it holds the names token) and a timer that
runs it every minute (a launchd agent on macOS, a systemd user timer elsewhere), and INSTALL.txt says how to start it,
check it and turn it off. Without --names nothing here reads or sends a session title.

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
NAMES_TOOL = os.path.join(HERE, "..", "tools", "names_local.py")
HOME_NAMES = "~/.local/share/live-office/names_local.py"
HOME_NAMES_CONF = "~/.config/live-office/names.conf"
AGENT = "com.live-office.names"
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


def plist(python, tool, conf):
    args = "".join("<string>%s</string>" % x for x in ("/usr/bin/env", python, "-I", tool, "--conf", conf))
    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
            '<plist version="1.0"><dict>\n'
            '<key>Label</key><string>%s</string>\n'
            '<key>ProgramArguments</key><array>%s</array>\n'
            '<key>StartInterval</key><integer>60</integer>\n'
            '<key>RunAtLoad</key><true/>\n'
            '<key>StandardOutPath</key><string>/dev/null</string>\n'
            '<key>StandardErrorPath</key><string>/dev/null</string>\n'
            '</dict></plist>\n' % (AGENT, args))


def names_step(a, out):
    """The optional names step: names.conf (600), the tool and its timer in --out; the lines that put them in place."""
    text = sys.stdin.read() if a.names == "-" else open(os.path.expanduser(a.names), encoding="utf-8").read()
    conf = os.path.join(out, "names.conf")
    fd = os.open(conf, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text if text.endswith("\n") else text + "\n")
    os.chmod(conf, 0o600)
    shutil.copyfile(NAMES_TOOL, os.path.join(out, "names_local.py"))
    r = subprocess.run([sys.executable, "-I", NAMES_TOOL, "--conf", conf, "--check"], capture_output=True, text=True)
    if r.returncode != 0:
        os.unlink(conf)
        sys.exit("names.conf refused: %s" % r.stdout.strip().replace(conf, "names.conf"))
    tool, home_conf = os.path.expanduser(HOME_NAMES), os.path.expanduser(HOME_NAMES_CONF)
    steps = ["# Names on the screen (you asked for them with --names): %s" % r.stdout.strip()[len("names: "):],
             "mkdir -p %s %s" % (os.path.dirname(HOME_NAMES), os.path.dirname(HOME_NAMES_CONF)),
             "install -m 644 %s %s" % (shlex.quote(os.path.join(out, "names_local.py")), HOME_NAMES),
             "install -m 600 %s %s" % (shlex.quote(conf), HOME_NAMES_CONF),
             "%s -I %s --dry-run --show      # what would be sent, sending nothing" % (a.python, HOME_NAMES)]
    if sys.platform == "darwin":
        dst = "~/Library/LaunchAgents/%s.plist" % AGENT
        with open(os.path.join(out, AGENT + ".plist"), "w", encoding="utf-8") as f:
            f.write(plist(a.python, tool, home_conf))
        steps += ["mkdir -p ~/Library/LaunchAgents && cp %s %s" % (shlex.quote(os.path.join(out, AGENT + ".plist")), dst),
                  "launchctl bootstrap gui/$(id -u) %s      # every minute from now on" % dst,
                  "# to turn names off: launchctl bootout gui/$(id -u)/%s && %s -I %s --clear" % (AGENT, a.python, HOME_NAMES)]
    else:
        unit = os.path.join(out, "live-office-names")
        with open(unit + ".service", "w", encoding="utf-8") as f:
            f.write("[Unit]\nDescription=Live Office names (titles and steps to your own office)\n\n[Service]\nType=oneshot\n"
                    "ExecStart=/usr/bin/env %s -I %s --conf %s\n" % (a.python, tool, home_conf))
        with open(unit + ".timer", "w", encoding="utf-8") as f:
            f.write("[Unit]\nDescription=Live Office names, every minute\n\n[Timer]\nOnBootSec=1min\nOnUnitActiveSec=1min\n\n"
                    "[Install]\nWantedBy=timers.target\n")
        steps += ["mkdir -p ~/.config/systemd/user && cp %s %s ~/.config/systemd/user/" % (shlex.quote(unit + ".service"), shlex.quote(unit + ".timer")),
                  "systemctl --user daemon-reload && systemctl --user enable --now live-office-names.timer      # every minute from now on",
                  "# to turn names off: systemctl --user disable --now live-office-names.timer && %s -I %s --clear" % (a.python, HOME_NAMES)]
    return steps


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--conf", help="a hook.conf, or - to read it on stdin")
    ap.add_argument("--names", help="optional, off by default: a names.conf (or - for stdin) to show session titles on the "
                                    "screen; see tools/names_local.py for what it reads and sends")
    ap.add_argument("--cli", default="claude", help="comma-separated: " + ", ".join(SETTINGS))
    ap.add_argument("--out", default="live-office-install")
    ap.add_argument("--python", default="python3", help="the interpreter the CLI starts the hook with")
    a = ap.parse_args()
    if not a.conf and not a.names:
        ap.error("--conf is needed (or --names alone, for the names step only)")
    if a.conf == "-" and a.names == "-":
        ap.error("only one of --conf and --names can read stdin")

    out = os.path.abspath(os.path.expanduser(a.out))
    os.makedirs(out, mode=0o700, exist_ok=True)
    if not a.conf:
        steps = names_step(a, out)
        with open(os.path.join(out, "INSTALL.txt"), "w", encoding="utf-8") as f:
            f.write("\n".join(steps) + "\n")
        print("\n".join(steps))
        print("\nNothing outside %s was changed. Read the files, then run the lines above (also in INSTALL.txt)." % out)
        return 0

    clis = [c.strip() for c in a.cli.split(",") if c.strip()]
    unknown = [c for c in clis if c not in SETTINGS]
    if unknown or not clis:
        sys.exit("--cli: %s; known: %s" % (", ".join(unknown) or "none given", ", ".join(SETTINGS)))
    conf = read_conf(a.conf)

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
    if a.names:
        steps += names_step(a, out)
    else:
        steps += ["# Names on the screen: off (the default). Nothing here reads or sends a session title; the optional",
                  "# step is in the README, Names on the screen (install.py --names)"]
    with open(os.path.join(out, "INSTALL.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(steps) + "\n")
    print("\n".join(steps))
    print("\nNothing outside %s was changed. Read the diff, then run the lines above (also in INSTALL.txt)." % out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
