#!/usr/bin/env python3
"""tts/server.py and tts/fetch_models.py without any model: made-up engines, made-up model files and a local server
standing in for the model hosts.
    python3 tests/test_tts.py
"""
import hashlib
import http.server
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FETCH = os.path.join(ROOT, "tts", "fetch_models.py")
spec = importlib.util.spec_from_file_location("tts_server", os.path.join(ROOT, "tts", "server.py"))
tts = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tts)


class FakeEngine:
    loads = []
    calls = []

    def __init__(self, folder, voice, kokoro):
        FakeEngine.loads.append(voice["engine"])
        if voice.get("model") == "broken.onnx":
            raise RuntimeError("no")

    def wav(self, voice, text, speed):
        FakeEngine.calls.append((voice["id"], text, speed))
        if text == "explode":
            raise ValueError("engine trouble")
        return tts.wav_bytes(b"\0\0" * 2205, 22050)


def manifest(folder, files):
    m = {"kokoro": {"model": "k.onnx", "voices": "k.bin"},
         "voices": [{"id": "ru-a", "lang": "ru", "sex": "m", "engine": "piper", "model": "a.onnx", "default": True},
                    {"id": "ru-b", "lang": "ru", "engine": "piper", "model": "b.onnx", "default": True},
                    {"id": "ru-x", "lang": "ru", "engine": "piper", "model": "broken.onnx", "default": True},
                    {"id": "en-a", "lang": "en", "sex": "f", "engine": "kokoro", "kokoro_voice": "af_x", "default": True},
                    {"id": "ru-nc", "lang": "ru", "engine": "piper", "model": "nc.onnx", "default": False},
                    {"id": "ru-s", "lang": "ru", "sex": "f", "engine": "silero", "model": "s.pt", "silero_speaker": "xenia", "default": True}],
         "files": files}
    path = os.path.join(folder, "models.json")
    with open(path, "w") as f:
        json.dump(m, f)
    return path


class SpeechServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tts.ENGINES = {"piper": FakeEngine, "kokoro": FakeEngine}
        cls.dir = tempfile.mkdtemp(prefix="lo-tts-")
        files = {}
        for name, body in {"a.onnx": b"A" * 10, "a.onnx.json": b"{}", "k.onnx": b"K" * 7, "k.bin": b"V" * 3,
                           "broken.onnx": b"B", "broken.onnx.json": b"{}"}.items():
            with open(os.path.join(cls.dir, name), "wb") as f:
                f.write(body)
            files[name] = {"size": len(body), "sha256": hashlib.sha256(body).hexdigest(), "url": "https://x/" + name}
        files["b.onnx"] = {"size": 5, "sha256": "0" * 64, "url": "https://x/b.onnx"}         # listed, not in the folder
        with open(os.path.join(cls.dir, "b.onnx.json"), "wb") as f:
            f.write(b"{}")
        files["b.onnx.json"] = {"size": 2, "sha256": "0" * 64, "url": "https://x/b.onnx.json"}
        cls.srv, cls.voices = tts.make_server(cls.dir, manifest(cls.dir, files))
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.url = "http://127.0.0.1:%d" % cls.srv.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def call(self, path, body=None, raw=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(self.url + path, data, {"Content-Type": "application/json"}, method="POST" if data is not None else "GET")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, r.read(), r.headers.get("Content-Type")
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.read(), e.headers.get("Content-Type")

    def test_voices_lists_only_what_is_there_and_loads(self):
        self.voices.warm()
        code, body, _ = self.call("/voices")
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body)["voices"], [{"id": "ru-a", "lang": "ru", "sex": "m"}, {"id": "en-a", "lang": "en", "sex": "f"}])
        self.assertEqual(self.call("/healthz")[:2], (200, b"ok"))

    def test_synth_wav_and_limits(self):
        FakeEngine.calls.clear()
        code, body, ctype = self.call("/synth", {"voice": "ru-a", "text": "  Жду\n тебя. ", "speed": 1.05})
        self.assertEqual((code, ctype), (200, "audio/wav"))
        with wave.open(io.BytesIO(body)) as w:
            self.assertEqual((w.getnchannels(), w.getsampwidth(), w.getframerate()), (1, 2, 22050))
        self.assertEqual(FakeEngine.calls[-1], ("ru-a", "Жду тебя.", 1.05))
        self.assertEqual(self.call("/synth", {"voice": "en-a", "text": "Done!"})[0], 200)
        self.assertEqual(self.call("/synth", {"voice": "ru-b", "text": "Жду."})[0], 404)          # files missing
        self.assertEqual(self.call("/synth", {"voice": "ru-nc", "text": "Жду."})[0], 404)         # not fetched
        self.assertEqual(self.call("/synth", {"voice": "zz", "text": "Жду."})[0], 404)
        self.assertEqual(self.call("/synth", {"voice": "ru-a", "text": "я" * 201})[0], 400)
        self.assertEqual(self.call("/synth", {"voice": "ru-a", "text": "   "})[0], 400)
        self.assertEqual(self.call("/synth", {"voice": "ru-a", "text": "Жду.", "speed": 3})[0], 400)
        self.assertEqual(self.call("/synth", raw=b"{not json")[0], 400)
        self.assertEqual(self.call("/synth", raw=b"x" * 5000)[0], 413)
        self.assertEqual(self.call("/synth", {"voice": "ru-a", "text": "explode"})[0], 500)
        self.assertEqual(self.call("/synth", {"voice": "ru-a", "text": "Снова."})[0], 200)        # an engine error does not stop it


class FakeTensor:
    def __init__(self, xs):
        self.xs = list(xs)

    def clamp(self, lo, hi):
        return FakeTensor(min(hi, max(lo, x)) for x in self.xs)

    def __mul__(self, k):
        return FakeTensor(x * k for x in self.xs)

    def to(self, dtype):
        assert dtype == "int16"
        return FakeTensor(int(x) for x in self.xs)

    def tolist(self):
        return list(self.xs)


class FakeSileroModel:
    def __init__(self):
        self.calls, self.device = [], None

    def to(self, device):
        self.device = device

    def apply_tts(self, **kw):
        self.calls.append(kw)
        return FakeTensor([0.0, 0.5, -0.5, 2.0, -2.0] * 4)        # out of range at the end: clipped, never wrapped


class FakeTorch:
    """torch as far as the Silero engine uses it: set_num_threads, package.PackageImporter, device, int16, tensors."""
    int16 = "int16"

    def __init__(self):
        self.threads, self.opened, self.model = None, [], FakeSileroModel()
        torch = self

        class Importer:
            def __init__(self, path):
                torch.opened.append(path)

            def load_pickle(self, package, name):
                assert (package, name) == ("tts_models", "model")
                return torch.model
        self.package = type("package", (), {"PackageImporter": Importer})

    def set_num_threads(self, n):
        self.threads = n

    def device(self, name):
        return "device:" + name


class SileroEngine(unittest.TestCase):
    def setUp(self):
        self.torch = FakeTorch()
        self.saved = sys.modules.get("torch")
        sys.modules["torch"] = self.torch

    def tearDown(self):
        if self.saved is None:
            sys.modules.pop("torch", None)
        else:
            sys.modules["torch"] = self.saved

    def test_loads_the_package_once_on_the_containers_threads(self):
        voice = {"id": "ru-xenia", "engine": "silero", "model": "v5_6_ru.pt", "silero_speaker": "xenia"}
        e = tts.Silero("/models", voice, None)
        self.assertEqual(self.torch.opened, ["/models/v5_6_ru.pt"])
        self.assertEqual((self.torch.threads, self.torch.model.device), (tts.THREADS, "device:cpu"))
        self.assertEqual(tts.THREADS, 2)

    def test_wav_speaker_pace_numbers_and_clipping(self):
        voice = {"id": "ru-baya", "engine": "silero", "model": "v5_6_ru.pt", "silero_speaker": "baya"}
        e = tts.Silero("/models", voice, None)
        data = e.wav(voice, "Готово: тесты 25 из 25, рост 5%.", 1.0)
        kw = self.torch.model.calls[-1]
        self.assertEqual(kw["text"], "Готово: тесты двадцать пять из двадцать пять, рост пять процентов.")
        self.assertEqual((kw["speaker"], kw["sample_rate"], kw["put_accent"], kw["put_yo"]), ("baya", 24000, True, True))
        self.assertNotIn("ssml_text", kw)
        with wave.open(io.BytesIO(data)) as w:
            self.assertEqual((w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()), (1, 2, 24000, 20))
            frames = w.readframes(5)
        self.assertEqual(list(memoryview(frames).cast("h")) if sys.byteorder == "little" else None, [0, 16383, -16383, 32767, -32767])
        e.wav(voice, "Жду тебя <сейчас> & потом.", 0.9)            # slower: SSML prosody in per cent, its own signs left out
        kw = self.torch.model.calls[-1]
        self.assertNotIn("text", kw)
        self.assertEqual(kw["ssml_text"], '<speak><prosody rate="90%">Жду тебя сейчас и потом.</prosody></speak>')
        e.wav(voice, "Ещё раз.", 0.95)
        self.assertIn('rate="95%"', self.torch.model.calls[-1]["ssml_text"])
        with self.assertRaises(ValueError):                         # nothing it can read: an error, never a silent clip
            e.wav(voice, "ok!", 1.0)

    def test_russian_numbers(self):
        n = tts.ru_number
        self.assertEqual([n(x) for x in ("0", "1", "11", "21", "60", "685", "1000", "1001", "2001", "21000", "1250000")],
                         ["ноль", "один", "одиннадцать", "двадцать один", "шестьдесят", "шестьсот восемьдесят пять", "тысяча",
                          "тысяча один", "две тысячи один", "двадцать одна тысяча", "один миллион двести пятьдесят тысяч"])
        self.assertEqual(n("007"), "ноль ноль семь")                     # a leading zero: digit by digit
        self.assertEqual(n("1" * 13), " ".join(["один"] * 13))
        self.assertEqual(tts.ru_text("Пулл-реквест номер 685 + 2"), "Пулл-реквест номер шестьсот восемьдесят пять плюс два")


class Fallback(unittest.TestCase):
    """Irina is the Russian fallback: listed only while no default Russian voice (Silero) is there and loads."""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="lo-fallback-")
        files = {}
        for name, body in {"s.pt": b"S" * 9, "i.onnx": b"I" * 4, "i.onnx.json": b"{}", "k.onnx": b"K", "k.bin": b"V"}.items():
            with open(os.path.join(self.dir, name), "wb") as f:
                f.write(body)
            files[name] = {"size": len(body), "sha256": hashlib.sha256(body).hexdigest(), "url": "https://x/" + name}
        self.m = {"kokoro": {"model": "k.onnx", "voices": "k.bin"}, "files": files,
                  "voices": [{"id": "ru-xenia", "lang": "ru", "sex": "f", "engine": "silero", "model": "s.pt", "silero_speaker": "xenia", "default": True},
                             {"id": "ru-baya", "lang": "ru", "sex": "f", "engine": "silero", "model": "s.pt", "silero_speaker": "baya", "default": False},
                             {"id": "ru-irina", "lang": "ru", "sex": "f", "engine": "piper", "model": "i.onnx", "default": False},
                             {"id": "en-heart", "lang": "en", "sex": "f", "engine": "kokoro", "kokoro_voice": "af_heart", "default": True}]}
        self.saved = tts.ENGINES
        FakeEngine.loads.clear()

    def tearDown(self):
        tts.ENGINES = self.saved

    def test_one_russian_voice_the_others_only_when_it_fails(self):
        tts.ENGINES = {"piper": FakeEngine, "kokoro": FakeEngine, "silero": FakeEngine}
        v = tts.Voices(self.dir, self.m)
        self.assertEqual([x["id"] for x in v.listed()], ["ru-xenia", "en-heart"])
        v.warm()
        self.assertEqual(sorted(FakeEngine.loads), ["kokoro", "silero"])          # no Irina
        for off in ("ru-irina", "ru-baya"):
            with self.assertRaises(KeyError):
                v.synth(off, "Жду.", 1.0)                                     # not offered, not spoken
        self.assertEqual(v.synth("ru-xenia", "Жду.", 1.0)[:4], b"RIFF")

    def test_a_model_without_that_speaker_gives_the_next_silero_voice(self):
        class Speakers(FakeEngine):
            speakers = ["baya", "aidar"]
        tts.ENGINES = {"piper": FakeEngine, "kokoro": FakeEngine, "silero": Speakers}
        v = tts.Voices(self.dir, self.m)
        v.warm()
        self.assertEqual([x["id"] for x in v.listed()], ["ru-baya", "en-heart"])   # the first fallback in order, one voice
        self.assertEqual(sorted(FakeEngine.loads), ["kokoro", "silero"])          # its model is already loaded

    def test_irina_steps_in_when_the_silero_model_will_not_load(self):
        class Broken(FakeEngine):
            def __init__(self, folder, voice, kokoro):
                FakeEngine.loads.append("silero")
                raise RuntimeError("no torch")
        tts.ENGINES = {"piper": FakeEngine, "kokoro": FakeEngine, "silero": Broken}
        v = tts.Voices(self.dir, self.m)
        v.warm()
        self.assertEqual([x["id"] for x in v.listed()], ["ru-irina", "en-heart"])
        self.assertEqual(sorted(FakeEngine.loads), ["kokoro", "piper", "silero"])  # the fallback is warmed too
        self.assertEqual(v.synth("ru-irina", "Жду.", 1.0)[:4], b"RIFF")

    def test_irina_when_the_silero_file_is_missing(self):
        tts.ENGINES = {"piper": FakeEngine, "kokoro": FakeEngine, "silero": FakeEngine}
        os.remove(os.path.join(self.dir, "s.pt"))
        self.assertEqual([x["id"] for x in tts.Voices(self.dir, self.m).listed()], ["ru-irina", "en-heart"])


class Manifest(unittest.TestCase):
    def test_public_defaults_are_voices_any_use_allows(self):
        with open(os.path.join(ROOT, "tts", "models.json"), encoding="utf-8") as f:
            m = json.load(f)
        ru = {v["id"]: v for v in m["voices"] if v["lang"] == "ru"}
        on = sorted(i for i, v in ru.items() if v.get("default"))
        self.assertEqual(on, [])                                           # the public copy speaks English by default
        self.assertTrue(all(v.get("default") for v in m["voices"] if v["lang"] == "en"))
        off = [v["id"] for v in m["voices"] if v["lang"] == "ru" and not v.get("default")]
        self.assertEqual(off, ["ru-baya", "ru-kseniya", "ru-xenia", "ru-irina", "ru-denis", "ru-dmitri", "ru-ruslan"])   # --include only
        f = m["files"][ru["ru-baya"]["model"]]
        self.assertTrue(f["url"].startswith("https://models.silero.ai/") and len(f["sha256"]) == 64 and f["size"] > 10 ** 8)
        with open(os.path.join(ROOT, "tts", "requirements.txt"), encoding="utf-8") as fh:
            req = fh.read()
        self.assertIn("torch==2.15.0+cpu", req.split())                  # the CPU-only build, pinned
        self.assertIn("https://download.pytorch.org/whl/cpu", req)


class Files(http.server.BaseHTTPRequestHandler):
    bodies = {}
    hits = []

    def do_GET(self):
        Files.hits.append(self.path)
        body = Files.bodies.get(self.path)
        if body is None:
            self.send_response(404); self.end_headers(); return
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class FetchModels(unittest.TestCase):
    def test_checked_by_hash_kept_once_and_bad_ones_dropped(self):
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Files)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = "http://127.0.0.1:%d" % srv.server_address[1]
        try:
            d = tempfile.mkdtemp(prefix="lo-fetch-")
            real = {"a.onnx": b"model-a" * 100, "a.onnx.json": b"{}", "k.onnx": b"kk" * 50, "k.bin": b"vv", "nc.onnx": b"nc", "nc.onnx.json": b"{}", "s.pt": b"silero",
                    "b.onnx": b"b-model", "b.onnx.json": b"{}", "broken.onnx": b"x", "broken.onnx.json": b"{}"}
            Files.bodies = {"/" + k: v for k, v in real.items()}
            files = {k: {"size": len(v), "sha256": hashlib.sha256(v).hexdigest(), "url": base + "/" + k} for k, v in real.items()}
            files["b.onnx"]["sha256"] = "f" * 64                                                     # the host serves something else
            man = manifest(d, files)
            dest = os.path.join(d, "models")
            run = lambda *a: subprocess.run([sys.executable, "-I", FETCH, "--manifest", man, "--dest", dest, *a], capture_output=True, text=True, timeout=30)
            r = run()
            self.assertEqual(r.returncode, 1, r.stdout)
            self.assertIn("b.onnx 0.0 MB: BAD", r.stdout)
            self.assertFalse(os.path.exists(os.path.join(dest, "b.onnx")) or os.path.exists(os.path.join(dest, "b.onnx.part")))
            self.assertIn("a.onnx 0.0 MB: fetched", r.stdout)
            self.assertIn("s.pt 0.0 MB: fetched", r.stdout)                                          # Silero: one file, no config
            self.assertNotIn("s.pt.json", r.stdout)
            self.assertFalse(os.path.exists(os.path.join(dest, "nc.onnx")))                        # off by default
            Files.hits.clear()
            r = run("--include", "ru-nc")
            self.assertIn("a.onnx 0.0 MB: ok", r.stdout)
            self.assertIn("nc.onnx 0.0 MB: fetched", r.stdout)
            self.assertNotIn("/a.onnx", Files.hits)                                                 # a good file is not fetched again
            with open(os.path.join(dest, "k.onnx"), "wb") as f:
                f.write(b"changed")
            r = run("--check")
            self.assertIn("k.onnx 0.0 MB: BAD", r.stdout)
            self.assertEqual(run("--include", "nope").returncode, 2)
        finally:
            srv.shutdown()


def compose_tmpfs():
    """{service: [tmpfs entries]} from service/compose.yml, read as text (no YAML library in the standard library)."""
    out, svc, in_services, in_tmpfs = {}, None, False, False
    with open(os.path.join(ROOT, "service", "compose.yml")) as f:
        for line in f:
            text = line.split("#", 1)[0].rstrip()
            if not text:
                continue
            indent = len(text) - len(text.lstrip())
            if indent == 0:
                in_services, svc = text == "services:", None
            elif in_services and indent == 2:
                svc, in_tmpfs = text.strip().rstrip(":"), False
                out[svc] = []
            elif svc and indent == 4:
                in_tmpfs = text.strip() == "tmpfs:"
            elif svc and in_tmpfs and indent == 6 and text.strip().startswith("- "):
                out[svc].append(text.strip()[2:].strip())
    return out


class ComposeFile(unittest.TestCase):
    def test_speech_tmp_allows_exec_office_tmp_does_not(self):
        # phonemizer copies libespeak-ng.so into a folder under /tmp and loads it from there: on a noexec tmpfs Kokoro
        # fails with "failed to map segment" and English goes silent (home server, 2026-11-29)
        t = compose_tmpfs()
        tts_tmp = [e for e in t["live-office-tts"] if e.split(":", 1)[0] == "/tmp"]
        self.assertEqual(len(tts_tmp), 1, t)
        opts = tts_tmp[0].partition(":")[2].split(",")
        for o in ("exec", "nosuid", "nodev", "mode=0700", "uid=10002"):    # exec, but only for the speech user
            self.assertIn(o, opts)
        office_tmp = [e for e in t["live-office"] if e.split(":", 1)[0] == "/tmp"]
        self.assertEqual(len(office_tmp), 1, t)
        self.assertNotIn("exec", office_tmp[0].partition(":")[2].split(","))


if __name__ == "__main__":
    unittest.main(verbosity=1)
