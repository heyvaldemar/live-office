#!/usr/bin/env python3
"""Live Office speech server: short phrases in, WAV out, next to the office service on the home server's own network.

Russian with Silero voices (Piper's Irina as the fallback), English with Kokoro, on the CPU. The model files lie in a
read-only folder, fetched once with tts/fetch_models.py (size and sha256 checked), so nothing is downloaded at run time
and the container needs no way out.
The office service (service/server.py, POST /api/tts) is its only client and keeps the cache; the page never reaches it.

    python3 server.py --models /models [--manifest models.json] [--bind 0.0.0.0] [--port 5002] [--warm]

GET  /healthz   ok
GET  /voices    {"voices": [{"id", "lang", "sex"}]}: the voices of models.json whose files are in the folder (and load);
                a language without a default voice there gets one off-by-default voice, the first in models.json (the fallback)
POST /synth     {"voice", "text", "speed"} -> audio/wav, 16-bit mono; text at most 200 characters, speed 0.8 to 1.25

One synthesis at a time; an engine loads on first use (or at start with --warm) and stays. It logs counts and error
types only, never a phrase.
"""
import argparse
import array
import io
import json
import os
import re
import sys
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_TEXT = 200
SPEED = (0.8, 1.25)
THREADS = max(1, int(os.environ.get("TTS_THREADS", "2")))     # compose gives the container two CPUs


def wav_bytes(pcm, rate):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


class Piper:
    """One Piper voice: its .onnx with the .onnx.json next to it."""

    def __init__(self, folder, voice, kokoro):
        from piper import PiperVoice
        self.v = PiperVoice.load(os.path.join(folder, voice["model"]))

    def wav(self, voice, text, speed):
        from piper import SynthesisConfig
        base = getattr(self.v.config, "length_scale", None) or 1.0     # the voice's own pace, then faster or slower
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            self.v.synthesize_wav(text, w, syn_config=SynthesisConfig(length_scale=base / speed))
        return buf.getvalue()


class Kokoro:
    """The Kokoro model and its voice styles, one for every English voice."""

    def __init__(self, folder, voice, kokoro):
        from kokoro_onnx import Kokoro as Model
        self.k = Model(os.path.join(folder, kokoro["model"]), os.path.join(folder, kokoro["voices"]))

    def wav(self, voice, text, speed):
        import numpy as np
        samples, rate = self.k.create(text, voice=voice["kokoro_voice"], speed=speed, lang=voice.get("kokoro_lang", "en-us"))
        return wav_bytes((np.clip(samples, -1.0, 1.0) * 32767).astype("<i2").tobytes(), rate)


ONES = "ноль один два три четыре пять шесть семь восемь девять".split()
TEENS = "десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать".split()
TENS = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"]
HUNDREDS = ["", "сто", "двести", "триста", "четыреста", "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"]
SCALES = ((10 ** 9, ("миллиард", "миллиарда", "миллиардов"), False), (10 ** 6, ("миллион", "миллиона", "миллионов"), False),
          (1000, ("тысяча", "тысячи", "тысяч"), True))


def _form(n, forms):                               # 1 тысяча, 2 тысячи, 5 тысяч
    n = n % 100
    return forms[2] if 10 < n < 20 else forms[0] if n % 10 == 1 else forms[1] if 2 <= n % 10 <= 4 else forms[2]


def _below_1000(n, female=False):
    words = [HUNDREDS[n // 100]] if n >= 100 else []
    n %= 100
    if 10 <= n < 20:
        return words + [TEENS[n - 10]]
    if n >= 20:
        words.append(TENS[n // 10])
        n %= 10
    if n:
        words.append({1: "одна", 2: "две"}.get(n, ONES[n]) if female else ONES[n])
    return words


def ru_number(digits):
    """A run of digits in Russian words, nominative ("685" -> "шестьсот восемьдесят пять"); a long one, or one with a
    leading zero, digit by digit."""
    if len(digits) > 12 or (len(digits) > 1 and digits[0] == "0"):
        return " ".join(ONES[int(c)] for c in digits)
    n = int(digits)
    if n == 0:
        return ONES[0]
    words = []
    for size, forms, female in SCALES:
        if n >= size:
            k = n // size
            words += ([] if k == 1 and female else _below_1000(k, female)) + [_form(k, forms)]   # "тысяча", not "одна тысяча"
            n %= size
    return " ".join(words + _below_1000(n))


SAY = {"%": " процентов ", "+": " плюс ", "&": " и ", "№": " номер ", "<": " ", ">": " "}   # "+" marks stress for Silero


def ru_text(text):
    """What Silero can read: it drops digits and any letter outside Russian, so numbers become words and a few signs
    their names (the page has already given Latin names their Russian sound)."""
    text = re.sub(r"\d+", lambda m: " " + ru_number(m.group()) + " ", text)
    text = "".join(SAY.get(c, c) for c in text)
    return re.sub(r" ([,.!?:;])", r"\1", " ".join(text.split()))


class Silero:
    """The Silero Russian model, one torch package (.pt) with a speaker for every Silero voice. The pace goes in as SSML
    (prosody rate in per cent), as apply_tts has no speed of its own."""

    RATE = 24000                                   # of its 8, 24 and 48 kHz: half the clip of 48, and the page's warm
                                                   # chain cuts above 7.5 kHz anyway

    def __init__(self, folder, voice, kokoro):
        import torch
        import warnings
        torch.set_num_threads(THREADS)             # the container's CPUs, not the host's: torch would take them all
        with warnings.catch_warnings():            # the package's own code has an old escape ('\^'): one line of noise
            warnings.simplefilter("ignore", SyntaxWarning)
            self.m = torch.package.PackageImporter(os.path.join(folder, voice["model"])).load_pickle("tts_models", "model")
        self.m.to(torch.device("cpu"))
        self.torch = torch
        self.speakers = list(getattr(self.m, "speakers", None) or [])   # empty when the model does not say: models.json is trusted

    def wav(self, voice, text, speed):
        text = ru_text(text)
        if not re.search("[а-яё]", text, re.I):
            raise ValueError("nothing Silero can read")
        kw = {"speaker": voice["silero_speaker"], "sample_rate": self.RATE, "put_accent": True, "put_yo": True}
        pace = round(speed * 100)
        if pace == 100:
            audio = self.m.apply_tts(text=text, **kw)
        else:                                      # SSML's rate in per cent: 90% is about 0.93 of the voice's own pace
            audio = self.m.apply_tts(ssml_text='<speak><prosody rate="%d%%">%s</prosody></speak>' % (pace, text), **kw)
        pcm = array.array("h", (audio.clamp(-1.0, 1.0) * 32767).to(self.torch.int16).tolist())   # 16-bit in torch
        if sys.byteorder == "big":
            pcm.byteswap()
        return wav_bytes(pcm.tobytes(), self.RATE)


ENGINES = {"piper": Piper, "kokoro": Kokoro, "silero": Silero}


class Voices:
    def __init__(self, folder, manifest):
        self.folder, self.m = folder, manifest
        self.engines, self.broken = {}, set()
        self.lock = threading.Lock()

    def files(self, v):
        if v["engine"] == "piper":
            return [v["model"], v["model"] + ".json"]
        if v["engine"] == "silero":
            return [v["model"]]
        return [self.m["kokoro"]["model"], self.m["kokoro"]["voices"]]

    @staticmethod
    def key(v):
        return "kokoro" if v["engine"] == "kokoro" else v["engine"] + ":" + v["model"]

    def file_ok(self, name):                       # there and of the pinned size (fetch_models.py checked the hash)
        f = self.m["files"].get(name)
        try:
            return f is not None and os.path.getsize(os.path.join(self.folder, name)) == f["size"]
        except OSError:
            return False

    def present(self):
        return [v for v in self.m["voices"] if v.get("engine") in ENGINES and self.key(v) not in self.broken
                and all(self.file_ok(n) for n in self.files(v))]

    def speaks(self, v):                           # a loaded Silero model that has no such speaker cannot say it
        e = self.engines.get(self.key(v))
        return v["engine"] != "silero" or not getattr(e, "speakers", None) or v["silero_speaker"] in e.speakers

    def listed(self):
        """What /voices offers: the default voices there; a language with none of them gets one off-by-default voice, the
        first one there in models.json's order (the fallback), so it still speaks with one voice."""
        vs = [v for v in self.present() if self.speaks(v)]
        main = {v["lang"] for v in vs if v.get("default")}
        out, fell = [], set()
        for v in vs:
            if v.get("default"):
                out.append(v)
            elif v["lang"] not in main and v["lang"] not in fell:
                fell.add(v["lang"])
                out.append(v)
        return out

    def engine(self, v):                           # under the lock
        k = self.key(v)
        if k not in self.engines:
            try:
                self.engines[k] = ENGINES[v["engine"]](self.folder, v, self.m.get("kokoro"))
            except Exception as e:
                self.broken.add(k)
                print("engine %s did not load: %s" % (v["engine"], type(e).__name__), flush=True)
                raise
        return self.engines[k]

    def warm(self):                                # the listed voices; a fallback too, once a voice it stands in for fails
        tried = set()
        while True:
            todo = [v for v in self.listed() if self.key(v) not in tried]
            if not todo:
                return
            for v in todo:
                if self.key(v) in tried:           # two speakers of one Silero model: one load
                    continue
                tried.add(self.key(v))
                try:
                    with self.lock:
                        self.engine(v)
                except Exception:
                    pass

    def synth(self, vid, text, speed):
        v = next((x for x in self.listed() if x["id"] == vid), None)
        if v is None:
            raise KeyError(vid)
        with self.lock:
            return self.engine(v).wav(v, text, speed)


class Handler(BaseHTTPRequestHandler):
    voices = None
    server_version = "live-office-tts"

    def log_message(self, *a):                     # no request lines: they would be the only trace of what was said
        pass

    def reply(self, code, body, ctype="text/plain; charset=utf-8"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/healthz":
            return self.reply(200, b"ok")
        if self.path == "/voices":
            vs = [{"id": v["id"], "lang": v["lang"], "sex": v.get("sex", "")} for v in self.voices.listed()]
            return self.reply(200, json.dumps({"voices": vs}).encode(), "application/json")
        self.reply(404, b"not found")

    def do_POST(self):
        if self.path != "/synth":
            return self.reply(404, b"not found")
        try:
            n = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            n = 0
        if n > 4096:
            return self.reply(413, b"too large")
        try:
            if n <= 0:
                raise ValueError("empty")
            d = json.loads(self.rfile.read(n))
            vid, text, speed = d["voice"], " ".join(str(d["text"]).split()), float(d.get("speed", 1.0))
            if not isinstance(vid, str) or not 0 < len(text) <= MAX_TEXT or not SPEED[0] <= speed <= SPEED[1]:
                raise ValueError("out of range")
        except Exception:
            return self.reply(400, b"bad request")
        try:
            data = self.voices.synth(vid, text, speed)
        except KeyError:
            return self.reply(404, b"no such voice")
        except Exception as e:
            print("synthesis failed: %s" % type(e).__name__, flush=True)
            return self.reply(500, b"synthesis failed")
        self.reply(200, data, "audio/wav")


def make_server(models, manifest, bind="127.0.0.1", port=0):
    with open(manifest, encoding="utf-8") as f:
        m = json.load(f)
    handler = type("H", (Handler,), {"voices": Voices(models, m)})
    return ThreadingHTTPServer((bind, port), handler), handler.voices


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--models", required=True)
    ap.add_argument("--manifest", default=os.path.join(HERE, "models.json"))
    ap.add_argument("--bind", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=5002)
    ap.add_argument("--warm", action="store_true", help="load the engines of the voices present at start")
    a = ap.parse_args(argv)
    srv, voices = make_server(a.models, a.manifest, a.bind, a.port)
    if a.warm:
        voices.warm()
    print("live-office-tts listening port=%d voices=%d" % (srv.server_address[1], len(voices.listed())), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
