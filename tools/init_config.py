#!/usr/bin/env python3
"""First start of the office: write a config with fresh secrets once, then say how to open the page.

    init_config.py --config /data/config.json                  # create it if it is not there; print the page link
    init_config.py --config /data/config.json hook --host NAME [--addr IP] [--port 9998]
                                                                # print a hook.conf for one machine (key=value lines)
    init_config.py --config /data/config.json names --host NAME [--url URL]
                                                                # print a names.conf for one machine: the optional names
                                                                # layer (tools/names_local.py), off unless you run this

The quick start (compose.yaml) runs the first form in a one-shot container before the office starts, as the office's
own user, into the office's data volume; nothing is written anywhere else. An existing config is never changed: to
start over, remove the volume (docker compose down -v). The secrets come from the operating system's random source
(secrets.token_hex) and are printed only where they are needed: the page token in the link, the shared secret in the
hook.conf the second form prints for the owner to put on a machine, the names token in the names.conf the third form
prints. Standard library only.
"""
import argparse
import json
import os
import re
import secrets
import sys

LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,31}")


def fresh():
    return {
        "bind": "0.0.0.0",                     # inside the container; compose.yaml decides which host address it is on
        "udp_port": 9998,
        "http_port": 8080,
        "secret": secrets.token_hex(24),       # signs every datagram (HMAC-SHA256); the hooks get it in hook.conf
        "page_auth": "token",
        "page_token": secrets.token_hex(16),   # the page link carries it once and the page keeps it as a cookie
        "names_token": secrets.token_hex(16),  # the optional names layer (POST /api/names/fresh); unused by default
        "session_ttl_min": 45,
        "silent_after_min": 180,
        "data_dir": "/data",
        "theme": {"default": "cozy", "every_min": 10},
        "servers_title": "",                   # empty: the server room is titled in the screen's own language
        "home_host_title": "Desk",             # what the page says a session runs on, unless "servers" names its host
        "rooms_by_folder": True,               # each project folder gets a room of its own (by its keyed hash)
        "rooms": {                             # the page's room titles; rename them to your teams
            "hub": {"en": "Platform", "ru": "Платформа"}, "flagship": {"en": "Product", "ru": "Продукт"},
            "fleet": {"en": "Mobile", "ru": "Мобайл"}, "upstream": {"en": "Open source", "ru": "Open source"},
            "programs": {"en": "Data", "ru": "Данные"}, "content": {"en": "Docs", "ru": "Документация"},
            "career": {"en": "Design", "ru": "Дизайн"}, "personal": {"en": "Projects", "ru": "Проекты"},
        },
        "tts_url": "http://live-office-tts:5002",   # the voices profile; without it the page speaks with the device's voices
        "tts_cache_mb": 100,
        "servers": [],
    }


def load(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as e:
        sys.exit("config %s cannot be read (%s): fix or remove it, nothing was changed" % (path, e))


def create(path):
    cfg = load(path)
    if cfg is None:
        cfg = fresh()
        tmp = path + ".partial"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
            f.write("\n")
        os.replace(tmp, path)
        print("live-office: wrote a new config with fresh secrets to %s" % path, flush=True)
    else:
        print("live-office: config %s is there, left as it is" % path, flush=True)
    port = os.environ.get("OFFICE_HTTP_PORT", "8080")
    host = os.environ.get("OFFICE_PAGE_HOST", "localhost")
    if cfg.get("page_auth", "token") == "token" and cfg.get("page_token"):
        print("live-office: open http://%s:%s/?t=%s once on the screen; it keeps a cookie after that" % (host, port, cfg["page_token"]), flush=True)
    else:
        print("live-office: open http://%s:%s/" % (host, port), flush=True)
    print("live-office: a made-up team without any hook: http://%s:%s/?demo (after the link above)" % (host, port), flush=True)
    print("live-office: a hook for this machine: docker compose run --rm -T init hook --host NAME | python3 hook/install.py --conf -", flush=True)
    return 0


def hook(path, host, addr, port):
    cfg = load(path)
    if cfg is None:
        sys.exit("no config at %s yet: start the office first (docker compose up -d)" % path)
    if not LABEL.fullmatch(host):
        sys.exit("--host: letters, digits, - _ . (up to 32), like laptop or build-box")
    secret = (cfg.get("host_secrets") or {}).get(host) or cfg["secret"]
    sys.stdout.write("host=%s\naddr=%s\nport=%d\nsecret=%s\n" % (host, addr, port, secret))
    return 0


def names(path, host, url):
    cfg = load(path)
    if cfg is None:
        sys.exit("no config at %s yet: start the office first (docker compose up -d)" % path)
    if not LABEL.fullmatch(host):
        sys.exit("--host: letters, digits, - _ . (up to 32), the same label as that machine's hook.conf")
    if not re.fullmatch(r"https?://[A-Za-z0-9.:\[\]-]+/?", url):
        sys.exit("--url: the office as that machine reaches it, scheme://host[:port], like http://192.0.2.20:8080")
    if not cfg.get("names_token"):
        sys.exit("the config has no names_token")
    sys.stdout.write("url=%s\ntoken=%s\nhost=%s\nsteps=on\n" % (url.rstrip("/"), cfg["names_token"], host))
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--config", default="/data/config.json")
    sub = ap.add_subparsers(dest="cmd")
    h = sub.add_parser("hook", help="print a hook.conf for one machine")
    h.add_argument("--host", required=True, help="the label this machine shows on the screen")
    h.add_argument("--addr", default="127.0.0.1", help="the office's address as that machine reaches it (an IP literal)")
    h.add_argument("--port", type=int, default=9998)
    n = sub.add_parser("names", help="print a names.conf for one machine (the optional names layer)")
    n.add_argument("--host", required=True, help="that machine's label, as in its hook.conf")
    n.add_argument("--url", default="http://localhost:%s" % os.environ.get("OFFICE_HTTP_PORT", "8080"),
                   help="the office's page address as that machine reaches it")
    a = ap.parse_args()
    if a.cmd == "names":
        return names(a.config, a.host, a.url)
    if a.cmd == "hook":
        return hook(a.config, a.host, a.addr, a.port)
    return create(a.config)


if __name__ == "__main__":
    sys.exit(main())
