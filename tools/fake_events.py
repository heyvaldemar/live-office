#!/usr/bin/env python3
"""Send signed fake hook events to a Live Office service, to try the TV page without real sessions.

  fake_events.py --config dev-config.local [--sessions 12] [--seconds 600] [--names]

Reads addr/ports/secret/tokens from the service config. Fake sessions arrive, work with different
tools, ask for permission, finish, drink coffee and leave, so every pose of the page gets shown.
With --names it also posts names for some of them, like the map watchdog does.
"""
import argparse
import hashlib
import hmac
import json
import random
import socket
import time
import urllib.request


def sha16(s):
    return hashlib.sha256(s.encode()).hexdigest()[:16]


class Fake:
    def __init__(self, cfg, host_label):
        self.addr, self.port, self.secret = cfg["bind"], cfg["udp_port"], cfg["secret"].encode()
        self.host = host_label
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)

    def send(self, sid, ev, kind=None, wait=None):
        t = time.time()
        stamp = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + ".%03dZ" % int((t % 1) * 1000)
        payload = json.dumps({"v": 1, "t": stamp, "host": self.host, "sid": sid, "proj": "0" * 16, "ev": ev,
                              "kind": kind, "wait": wait}, separators=(",", ":")).encode()
        mac = hmac.new(self.secret, payload, hashlib.sha256).hexdigest().encode()
        self.sock.sendto(payload + b"\n" + mac, (self.addr, self.port))


GOALS = ["flagship", "fleet", "upstream", "programs", "content", "career", "hub"]
TITLES = ["Недельный прогон флагмана", "Триаж флота", "Ответы в upstream", "Программы партнёров", "Сайт и посты", "Резюме", "Штаб портфолио"]
NOWS = ["Сверяю цифры с публичной страницей и жду зелёный прогон", "Правлю карточку шаблона после ревью", "Готовлю ответ мейнтейнеру",
        "Собираю текст для заявки", "Проверяю черновик поста перед публикацией", "Обновляю строки в резюме", "Свожу отчёты сессий"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--sessions", type=int, default=12)
    ap.add_argument("--seconds", type=int, default=600)
    ap.add_argument("--names", action="store_true")
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    cfg.setdefault("bind", "127.0.0.1")
    cfg.setdefault("udp_port", 9998)
    cfg.setdefault("http_port", 8080)
    f = Fake(cfg, "fake")
    rnd = random.Random(7)
    sids = [sha16("fake-session-%d" % i) for i in range(a.sessions)]
    if a.names:
        names = {}
        for i, sid in enumerate(sids[:len(GOALS)]):
            names[sid] = {"name": TITLES[i], "goal": GOALS[i], "now": NOWS[i], "needs_him": "", "state": "working"}
        req = urllib.request.Request("http://%s:%d/api/names" % (cfg["bind"], cfg["http_port"]), json.dumps(names).encode(),
                                     {"Authorization": "Bearer " + cfg["names_token"], "Content-Type": "application/json"})
        print("names:", urllib.request.urlopen(req, timeout=5).read().decode())
    kinds = ["edit", "run", "browser", "web", "read", "agent", "other"]
    state = {sid: {"phase": "new", "until": 0} for sid in sids}
    end = time.time() + a.seconds
    while time.time() < end:
        now = time.time()
        for sid in sids:
            s = state[sid]
            if now < s["until"]:
                continue
            ph = s["phase"]
            if ph == "new":
                f.send(sid, "SessionStart"); s.update(phase="prompt", until=now + rnd.uniform(0.5, 6))
            elif ph == "prompt":
                f.send(sid, "UserPromptSubmit"); s.update(phase="tool", until=now + rnd.uniform(1, 3), n=rnd.randint(3, 9))
            elif ph == "tool":
                k = rnd.choice(kinds)
                f.send(sid, "PreToolUse", kind=k)
                if k == "agent":
                    f.send(sid, "SubagentStart")
                s.update(phase="post", until=now + rnd.uniform(1.5, 6), kind=k)
            elif ph == "post":
                if s["kind"] == "agent":
                    f.send(sid, "SubagentStop")
                f.send(sid, "PostToolUse", kind=s["kind"])
                s["n"] -= 1
                r = rnd.random()
                if s["n"] <= 0:
                    f.send(sid, "Stop"); s.update(phase="idle", until=now + rnd.uniform(40, 120))
                elif r < 0.12:
                    f.send(sid, "Notification", wait=rnd.choice(["permission", "input"])); s.update(phase="asked", until=now + rnd.uniform(8, 20))
                else:
                    s.update(phase="tool", until=now + rnd.uniform(0.5, 3))
            elif ph == "asked":
                s.update(phase="tool", until=now + 1)
            elif ph == "idle":
                if rnd.random() < 0.25:
                    f.send(sid, "SessionEnd"); s.update(phase="gone", until=now + rnd.uniform(10, 30))
                else:
                    s.update(phase="prompt", until=now + rnd.uniform(1, 4))
            elif ph == "gone":
                s.update(phase="new", until=now + 1)
        time.sleep(0.25)


if __name__ == "__main__":
    main()
