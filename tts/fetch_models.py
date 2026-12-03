#!/usr/bin/env python3
"""Fetch the voice models of tts/models.json into a folder, once; every file is checked by its size and sha256.

    python3 -I tts/fetch_models.py --dest <folder> [--include ru-ruslan] [--manifest tts/models.json] [--check]

The default voices are fetched (Irina, the Russian fallback, is off by default since 2026-12-01: --include ru-irina);
--include adds one that is off by default (its licence note is in models.json and
THIRD_PARTY.md). A file already there with the right hash is left alone; a download that does not match is deleted, and
the run ends with exit 1. --check only checks what is there. Prints file names, sizes and ok / fetched / BAD, nothing else.
Standard library only.
"""
import argparse
import hashlib
import json
import os
import re
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,120}")


def needed(m, include):
    out = set()
    for v in m["voices"]:
        if not (v.get("default") or v["id"] in include):
            continue
        out.update([v["model"], v["model"] + ".json"] if v["engine"] == "piper" else [v["model"]] if v["engine"] == "silero"
                   else [m["kokoro"]["model"], m["kokoro"]["voices"]])
    return sorted(out)


def digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def good(path, f):
    return os.path.isfile(path) and os.path.getsize(path) == f["size"] and digest(path) == f["sha256"]


def fetch(url, path, f):
    if not (url.startswith("https://") or url.startswith("http://127.0.0.1:")):   # plain http only for the tests' own server
        return False
    part = path + ".part"
    h, n = hashlib.sha256(), 0
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "live-office-fetch/1"})
        with urllib.request.urlopen(req, timeout=60) as r, open(part, "wb") as out:
            for block in iter(lambda: r.read(1 << 20), b""):
                n += len(block)
                if n > f["size"]:
                    break
                h.update(block)
                out.write(block)
    except OSError:
        n = -1
    if n == f["size"] and h.hexdigest() == f["sha256"]:
        os.replace(part, path)
        return True
    try:
        os.remove(part)
    except OSError:
        pass
    return False


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--dest", required=True)
    ap.add_argument("--manifest", default=os.path.join(HERE, "models.json"))
    ap.add_argument("--include", action="append", default=[], help="a voice id that is off by default")
    ap.add_argument("--check", action="store_true", help="check the files there, fetch nothing")
    a = ap.parse_args(argv)
    with open(a.manifest, encoding="utf-8") as fh:
        m = json.load(fh)
    unknown = [i for i in a.include if i not in {v["id"] for v in m["voices"]}]
    if unknown:
        print("no such voice: %s" % ", ".join(unknown))
        return 2
    os.makedirs(a.dest, exist_ok=True)
    bad = 0
    for name in needed(m, set(a.include)):
        f = m["files"].get(name)
        if f is None or not NAME.fullmatch(name):
            print("%s: BAD (not in the manifest)" % name)
            bad += 1
            continue
        path = os.path.join(a.dest, name)
        if good(path, f):
            state = "ok"
        elif a.check:
            state = "BAD (missing or different)"
        else:
            state = "fetched" if fetch(f["url"], path, f) else "BAD (download failed or did not match)"
        bad += state.startswith("BAD")
        print("%s %.1f MB: %s" % (name, f["size"] / 1e6, state))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
