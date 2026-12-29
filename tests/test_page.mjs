// Page tests in headless Chrome: helpers come in and leave, the tick goes out by its timer and by the next event,
// the bell rings once per wait and never for the waits already there at load.
// No packages: Node 22+ (fetch, WebSocket) and Chrome (CHROME=/path/to/chrome to choose one).   node tests/test_page.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#000">'
  + '<script src="assets.js"></script><script src="office.js"></script><script src="music.js"></script><script src="voices.js"></script>'
  + '<script>OfficeView.ready.then(() => { window.ready = true; });</script></body></html>';
// a made-up sheet of layer strips (no licensed art): a skin body, eyes, an outfit in two colours, hair in two colours,
// a beard, a moustache, glasses and a beanie, each 400x96 with its own colours, for the looks made from layers
const PARTS = '<script>(() => { const c = document.createElement("canvas"); c.width = 3200; c.height = 96; const x = c.getContext("2d");'
  + ' const fill = (i, col, y, h) => { x.fillStyle = col; x.fillRect(i * 400, y, 400, h); };'
  + ' fill(0, "#c08060", 0, 96); fill(1, "#000001", 20, 1); fill(2, "#102030", 24, 8); fill(3, "#ff0000", 8, 4); fill(4, "#202020", 22, 1); fill(5, "#303030", 21, 1); fill(6, "#404040", 19, 1); fill(7, "#505050", 6, 2);'
  + ' const A = window.OFFICE_ASSETS; A.parts = { sheet: c.toDataURL(), perRow: 8, w: 400, h: 96, body: [0], eyes: [1], outfit: [[2, [[["102030ff", "304050ff"]]]]],'
  + ' hair: [3], hairPal: [[], [["ff0000ff", "00ff00ff"]]], beardOf: [0, 0], beard: [4], mustache: [5], glasses: [6], beanie: [7] };'
  + ' const g = document.createElement("canvas"); g.width = 1920; g.height = 64; const y = g.getContext("2d"); const pf = (i, col, yy, h) => { y.fillStyle = col; y.fillRect((i % 6) * 320, Math.floor(i / 6) * 32 + yy, 320, h); };'
  + ' pf(0, "#c08060", 0, 32); pf(2, "#ff0000", 2, 3);'
  + ' const sc = document.createElement("canvas"); sc.width = 192; sc.height = 15; const z = sc.getContext("2d"); for (let f = 0; f < 12; f++) { z.fillStyle = "#4280dd"; z.fillRect(f * 16, 0, 16, 15); z.fillStyle = f % 2 ? "#ebe4f2" : "#9bc246"; z.fillRect(f * 16 + 2, 3, 12, 7); }'
  + ' A.furniture.A_SCREEN = sc.toDataURL(); A.anim = Object.assign({}, A.anim, { A_SCREEN: [16, 12] });'
  + ' A.parts.pg = { sheet: g.toDataURL(), perRow: 6, w: 320, h: 32, frames: 10, box: [0, 0, 32, 32], body: [0], eyes: [1], hair: [2], beard: [3], mustache: [4], glasses: [5], beanie: [6] }; })();</script>';
const PAGE_PARTS = PAGE.replace('<script src="office.js">', PARTS + '<script src="office.js">');
const MIME = { '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.ttf': 'font/ttf', '.html': 'text/html; charset=utf-8' };
// a stand-in for the office's speech routes (POST /api/tts, /api/tts/voices, the clips): off, on, down, or slow (the clip after 400 ms)
const tts = { mode: 'off', asked: [] };
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')]);
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://x').pathname;
  const json = (code, d) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
  if (u === '/__tts') { const q = new URL(req.url, 'http://x').searchParams; if (q.get('mode')) tts.mode = q.get('mode'); json(200, tts.asked); return; }
  if (u === '/api/tts/voices') {
    if (tts.mode === 'off') { res.writeHead(404); res.end(); return; }
    if (tts.mode === 'baya') { json(200, { voices: [{ id: 'ru-baya', lang: 'ru', sex: 'f' }, { id: 'en-a', lang: 'en', sex: 'f' }] }); return; }   // «пусть baya звучит всегда»
    if (tts.mode === 'pair') { json(200, { voices: [{ id: 'ru-baya', lang: 'ru', sex: 'f' }, { id: 'ru-kseniya', lang: 'ru', sex: 'f' }, { id: 'en-a', lang: 'en', sex: 'f' }] }); return; }   // his two picks
    json(200, { voices: [{ id: 'ru-a', lang: 'ru', sex: 'm' }, { id: 'ru-b', lang: 'ru', sex: 'm' }, { id: 'ru-c', lang: 'ru', sex: 'f' }, { id: 'en-a', lang: 'en', sex: 'f' }] });
    return;
  }
  if (u === '/api/tts' && req.method === 'POST') {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      tts.asked.push(JSON.parse(b));
      if (tts.mode === 'down') { res.writeHead(503); res.end(); } else if (tts.mode === 'slow') setTimeout(() => json(200, { clip: '0123456789abcdef01234567' }), 400);
      else json(200, { clip: '0123456789abcdef01234567' });
    });
    return;
  }
  if (/^\/api\/tts\/[0-9a-f]{24}\.wav$/.test(u)) { res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(WAV); return; }
  if (u === '/t.html' || u === '/parts.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(u === '/t.html' ? PAGE : PAGE_PARTS); return; }
  const f = join(WEB, u.replace(/^\/+/, ''));
  if (!f.startsWith(WEB) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;

const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9800 + Math.floor(Math.random() * 150), prof = mkdtempSync(join(tmpdir(), 'office-test-'));
const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + prof, '--window-size=1280,720', '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let chromeSaid = '';                           // the tail of Chrome's own stderr, printed only if it never opens a page
proc.stderr.on('data', (c) => { chromeSaid = (chromeSaid + c).slice(-3000); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, failed = 0;
try {
  let page = null;
  for (let i = 0; i < 150 && !page; i++) { try { page = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ } if (!page) await sleep(200); }
  if (!page) throw new Error('Chrome opened no page target in 30 s (exit code ' + proc.exitCode + ', signal ' + proc.signalCode + '); its stderr:\n' + chromeSaid);
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const run = async (body) => {
    const r = await send('Runtime.evaluate', { expression: '(async () => {' + body + '})()', awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
    return r.result.result.value;
  };
  await send('Page.navigate', { url: base + '/t.html' });
  for (let i = 0; i < 50 && !(await run('return !!window.ready;').catch(() => false)); i++) await sleep(200);
  // a fresh office on its own canvas for each test, and a one-person model
  await run(`window.mk = () => { const c = document.createElement('canvas'); c.style.cssText = 'width:960px;height:540px;display:block'; document.body.appendChild(c); return OfficeView.create(c, {}); };
    window.M = (list) => ({ now: Date.now(), servers: [], people: list.map((x) => Object.assign({ name: 'Session ' + x.id, zone: 'fleet', state: 'work', helpers: 0 }, x)) });
    return true;`);
  const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log((ok ? 'ok    ' : 'FAIL  ') + name + (ok ? '' : '\n      got  ' + JSON.stringify(got) + '\n      want ' + JSON.stringify(want)));
  };

  const helpers = await run(`
    const v = mk(), r = {};
    v.setModel(M([{ id: 'a' }])); v.advance(1);
    r.none = v.bots.length;
    v.setModel(M([{ id: 'a', helpers: 2 }])); v.advance(0.05);
    const door = v.peek().scene.door;
    r.came = v.bots.length; r.fromDoor = v.bots.every((b) => b.mode === 'walk' && Math.hypot(b.x - door.x, b.y - door.y) < 24);
    v.advance(60);
    const p = v.people.get('a');
    r.standing = v.bots.every((b) => b.mode === 'stand' && !b.leaving); r.byDesk = v.bots.every((b) => Math.hypot(b.x - p.seat.x, b.y - p.seat.y) < 30);
    v.setModel(M([{ id: 'a', helpers: 6 }])); v.advance(60);
    r.capped = v.bots.length;
    v.setModel(M([{ id: 'a', helpers: 1 }])); v.advance(0.05);
    r.leaving = v.bots.filter((b) => b.leaving).length; r.leaveToDoor = v.bots.filter((b) => b.leaving).every((b) => b.mode === 'walk');
    v.advance(60);
    r.left = v.bots.length;
    v.setModel(M([{ id: 'a', state: 'idle', helpers: 0 }])); v.advance(60);
    r.gone = v.bots.length;
    const w = mk();                                       // at load, helpers already at work stand by the desk
    w.setModel(M([{ id: 'b', helpers: 2 }]));
    r.atLoad = w.bots.map((b) => b.mode);
    return r;`);
  check('helpers: none before the first SubagentStart', helpers.none, 0);
  check('helpers: two come in through the door', [helpers.came, helpers.fromDoor], [2, true]);
  check('helpers: they stand by their session\'s desk', [helpers.standing, helpers.byDesk], [true, true]);
  check('helpers: three at most', helpers.capped, 3);
  check('helpers: SubagentStop sends them back to the door', [helpers.leaving, helpers.leaveToDoor, helpers.left], [2, true, 1]);
  check('helpers: Stop clears the desk', helpers.gone, 0);
  check('helpers: at load they are there already, nobody walks in', helpers.atLoad, ['stand', 'stand']);

  const done = await run(`
    const v = mk(), r = {}; let clock = 1e12; v.clock = () => clock;
    v.setModel(M([{ id: 'd' }])); v.setModel(M([{ id: 'd', state: 'idle' }]));
    r.shown = v.doneOf('d');
    clock += 119000; r.at119 = v.doneOf('d');
    clock += 2000; r.at121 = v.doneOf('d');
    v.setModel(M([{ id: 'd', state: 'work' }])); v.setModel(M([{ id: 'd', state: 'idle' }]));
    r.again = v.doneOf('d');
    v.setModel(M([{ id: 'd', state: 'think' }])); r.nextEvent = v.doneOf('d');
    v.setModel(M([{ id: 'd', state: 'idle' }])); v.setModel(M([{ id: 'd', state: 'wait', wait: 'permission' }])); r.waitWins = v.doneOf('d');
    v.setModel(M([{ id: 'd', state: 'work' }])); v.setModel(M([{ id: 'd', state: 'idle' }])); v.setModel(M([{ id: 'd', state: 'idle', helpers: 1 }])); r.helperEvent = v.doneOf('d');
    const w = mk(); w.setModel(M([{ id: 'e', state: 'idle' }])); r.atLoad = w.doneOf('e');
    return r;`);
  check('done: Stop after work shows the tick', done.shown, true);
  check('done: the tick stays under two minutes and goes after them', [done.at119, done.at121], [true, false]);
  check('done: the next event puts it away', [done.again, done.nextEvent], [true, false]);
  check('done: a wait always wins over the tick', done.waitWins, false);
  check('done: a new helper is an event too', done.helperEvent, false);
  check('done: no tick for a session idle at load', done.atLoad, false);

  const bell = await run(`
    const v = mk(), calls = [], r = {};
    v.onWaitStart((id) => calls.push(id));
    v.setModel(M([{ id: 'x', state: 'wait', wait: 'input' }, { id: 'y' }]));
    r.atLoad = calls.slice();
    v.setModel(M([{ id: 'x', state: 'wait', wait: 'input' }, { id: 'y', state: 'wait', wait: 'permission' }]));
    v.setModel(M([{ id: 'x', state: 'wait', wait: 'input' }, { id: 'y', state: 'wait', wait: 'permission' }]));
    r.onStart = calls.slice();
    v.setModel(M([{ id: 'x', state: 'wait', wait: 'input' }, { id: 'y', state: 'wait', wait: 'permission' }, { id: 'z', state: 'wait', wait: 'input' }]));
    r.newcomer = calls.slice();
    const C = (id, t) => { const x = OfficeMusic.chime(id, t); return x === 'played' || x === 'asleep' ? 'rings' : x; };   // asleep: no tap yet in a headless browser
    r.limits = [C('a', 0), C('a', 5000), C('b', 5000), C('b', 10000), C('a', 25000), C('a', 30000), C('c', 35000), C('c', 40000)];
    OfficeMusic.toggle(); r.off = C('d', 1e9); OfficeMusic.toggle();
    const loud = await OfficeMusic.renderChime(false), soft = await OfficeMusic.renderChime(true);
    r.sound = { loudPeak: +loud.peak.toFixed(3), softer: soft.rms < loud.rms * 0.7, audible: loud.rms > 0.005 };
    return r;`);
  check('bell: silent for the waits already there at load', bell.atLoad, []);
  check('bell: rings when a session starts waiting, once per start', bell.onStart, ['y']);
  check('bell: a session that arrives waiting rings too', bell.newcomer, ['y', 'z']);
  check('bell: once in 30 s per session, once in 10 s for the office', bell.limits, ['rings', 'again', 'busy', 'rings', 'again', 'rings', 'busy', 'rings']);
  check('bell: M (music off) silences it', bell.off, 'off');
  check('bell: audible, under the limit, softer at night', [bell.sound.audible, bell.sound.loudPeak < 0.95, bell.sound.softer], [true, true, true]);
  const voice = await run(`
    const V = (name, lang, local) => ({ name, lang, localService: local, voiceURI: name, default: false });
    OfficeVoices.useVoices([V('Samantha', 'en-US', true), V('Daniel', 'en-GB', true), V('Zarvox', 'en-US', true), V('Google US English', 'en-US', false), V('Milena', 'ru-RU', true), V('Karen', 'en-AU', true), V('Grandma (English (United States))', 'en-US', true)]);
    const r = {}, a1 = OfficeVoices.pick('sess-a', 'en'), a2 = OfficeVoices.pick('sess-a', 'en');
    r.steady = a1.voice.name === a2.voice.name && a1.pitch === a2.pitch && a1.rate === a2.rate;
    const names = new Set(); for (let i = 0; i < 60; i++) names.add(OfficeVoices.pick('s' + i, 'en').voice.name);
    r.pool = [...names].sort(); r.ru = OfficeVoices.pick('x', 'ru').voice.name; r.none = OfficeVoices.pick('x', 'de');
    r.asleep = OfficeVoices.say('sess-a', 'Hello there');
    const v = mk(), said = []; v.onSay((id, line) => said.push([id, line])); v.start();
    v.setModel(M([{ id: 'p', now: 'Running the tests' }]));
    await new Promise((res) => setTimeout(res, 1500));
    r.said = said.slice(0, 1); v.stop();
    r.lang = [OfficeVoices.langOf('Нужен твой ответ.'), OfficeVoices.langOf('Kyverno #18458. I need your answer.'), OfficeVoices.langOf('Флагман: прогон. Done'),
      OfficeVoices.langOf('Прогнать e2e на AWS, GKE и AKS')];
    OfficeVoices.useVoices([V('Daniel', 'en-GB', true)]);
    r.male = OfficeVoices.pick('x', 'en').voice.name;                        // no female voice: a good male one still speaks
    const g = OfficeVoices.pick('sess-a', 'en'); r.gentle = g.pitch >= 0.94 && g.pitch <= 1.06 && g.rate >= 0.88 && g.rate <= 0.98;
    OfficeVoices.useVoices([V('Samantha', 'en-US', true), V('Daniel', 'en-GB', true)]);
    r.noRu = OfficeVoices.say('sess-a', 'Жду тебя.');
    const w = mk(); w.setModel(M([{ id: 'q', name: 'Fleet: triage', state: 'wait', wait: 'input' }, { id: 'z', name: 'Флот: триаж', state: 'wait', wait: 'input' }]));
    r.withName = w.phrase('q', 'waitYou'); r.otherScript = w.phrase('z', 'waitYou'); r.next = w.phrase('q', 'waitYou');
    return r;`);
  check('voices: a session keeps its voice, pitch and pace', voice.steady, true);
  check('voices: only voices of the device itself, no joke or robot voices, female first', voice.pool, ['Karen', 'Samantha']);
  check('voices: without a female voice a good male one speaks, and pitch and pace stay gentle', [voice.male, voice.gentle], ['Daniel', true]);
  check('voices: a Russian line gets a Russian voice, an unknown language none', [voice.ru, voice.none], ['Milena', null]);
  check('voices: silent until the first tap or key', voice.asleep, 'asleep');
  const EN_WORK = ['Working.', 'Busy.', 'Carrying on.'], EN_WAIT = ['I need your answer.', 'Waiting for you.', 'Come over, I have a question.'];
  check('voices: the dialog hands the voices a short phrase, never the map line', [voice.said.length, voice.said[0] && voice.said[0][0],
    voice.said[0] && EN_WORK.includes(voice.said[0][1].replace('Session p. ', ''))], [1, 'p', true]);
  check('voices: the language comes from the text, not the page; a Russian word makes it Russian', voice.lang, ['ru', 'en', 'ru', 'ru']);
  check('voices: no voice of that language on the device, silence', voice.noRu, 'novoice');
  check('voices: always who first, short (before a colon), in the phrase\'s letters', [voice.withName.startsWith('Fleet. '), voice.otherScript.startsWith('Flot. '),
    EN_WAIT.includes(voice.otherScript.replace('Flot. ', ''))], [true, true, true]);
  check('voices: the next phrase is another variant', voice.next !== voice.withName, true);

  // neural voices from the office's speech server, and the fall back to the device's voices when it is down
  await fetch(base + '/__tts?mode=on');
  const nv = await run(`
    const V = (name, lang, local) => ({ name, lang, localService: local, voiceURI: name, default: false });
    OfficeVoices.useVoices([V('Samantha', 'en-US', true)]);                     // no Russian voice on the device
    const played = [], spoken = [], r = {};
    HTMLMediaElement.prototype.play = function () { if (this.src.includes('/api/tts/')) played.push({ src: this.src.replace(location.origin, ''), rate: this.playbackRate, keep: this.preservesPitch, vol: this.volume }); return window.playFails ? Promise.reject(new Error('no')) : Promise.resolve(); };
    speechSynthesis.speak = (u) => spoken.push(u.text);
    window.SpeechSynthesisUtterance = function (t) { this.text = t; };          // made-up voices cannot go into a real one
    await OfficeVoices.refreshNeural();
    dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));                 // the first key arms the voices
    const ask = async () => (await fetch('/__tts')).json();
    const a = OfficeVoices.pickNeural('sess-a', 'ru'), b = OfficeVoices.pickNeural('sess-a', 'ru');
    r.steady = JSON.stringify(a) === JSON.stringify(b);
    const ids = new Set(); for (let i = 0; i < 40; i++) ids.add(OfficeVoices.pickNeural('s' + i, 'ru').voice);
    r.spread = [...ids].sort(); r.en = OfficeVoices.pickNeural('x', 'en').voice; r.none = OfficeVoices.pickNeural('x', 'de');
    r.st = OfficeVoices.state().ru;
    const ac0 = new AudioContext(), into = ac0.createGain(), awake = OfficeMusic.voiceIn;
    OfficeMusic.voiceIn = () => into;                                         // the sound is awake: the clip goes through the warm chain
    r.said = OfficeVoices.say('sess-a', 'Жду  тебя.');
    await new Promise((res) => setTimeout(res, 700));
    OfficeMusic.voiceIn = awake;
    r.asked = (await ask()).slice(-1)[0]; r.played = played.slice(); r.spoken = spoken.slice();
    r.chain = [typeof OfficeMusic.voiceIn, OfficeMusic.voiceIn() === null || OfficeMusic.voiceIn() === OfficeMusic.voiceIn()];
    r.long = OfficeVoices.say('sess-a', 'Очень длинная строка. '.repeat(10));   // too long for a clip: the device, or nothing
    window.playFails = true; spoken.length = 0;
    r.failSaid = OfficeVoices.say('sess-b', 'Готово!');
    await new Promise((res) => setTimeout(res, 700));
    r.failSpoken = spoken.slice(); window.playFails = false;
    // a late clip: the device says this line, the neural voices stay; three late in a row rest that language alone
    OfficeVoices.useVoices([V('Samantha', 'en-US', true), V('Milena', 'ru-RU', true)]);
    OfficeVoices.useWait(150);
    const pause = (ms) => new Promise((res) => setTimeout(res, ms));
    const once = async (id, text, lang) => { spoken.length = 0; const x = OfficeVoices.say(id, text, lang); await pause(450); return [x, spoken.slice()]; };
    await fetch('/__tts?mode=slow');
    r.late1 = await once('sess-e', 'Working on it.', 'en');
    r.late2 = await once('sess-e', 'Reading the code.', 'en');
    r.late3 = await once('sess-e', 'Running the tests.', 'en');
    r.enRests = OfficeVoices.say('sess-e', 'Done.', 'en');
    r.ruStays = OfficeVoices.pickNeural('sess-e', 'ru') !== null;
    await once('sess-f', 'Правлю тесты.', 'ru'); await once('sess-f', 'Читаю код.', 'ru');
    await fetch('/__tts?mode=on'); r.inTime = await once('sess-f', 'Готово.', 'ru');
    await fetch('/__tts?mode=slow'); await once('sess-f', 'Жду тебя.', 'ru');
    r.ruCountReset = OfficeVoices.pickNeural('sess-f', 'ru') !== null;
    await fetch('/__tts?mode=pair'); await OfficeVoices.refreshNeural();      // the two Russian voices he picked by ear
    const xs = []; for (let i = 0; i < 60; i++) xs.push(OfficeVoices.pickNeural('s' + i, 'ru'));
    r.xVoices = [...new Set(xs.map((x) => x.voice))].sort(); r.xSpeeds = [...new Set(xs.map((x) => x.speed))];
    const range = (v) => { const t = xs.filter((x) => x.voice === v).map((x) => x.tone); return [Math.min(...t), Math.max(...t)]; };
    r.xTones = [range('ru-baya'), range('ru-kseniya')];
    r.hub = OfficeVoices.pickNeural('9b451a2bda7746a4', 'ru');                // the figure whose voice he liked best
    await fetch('/__tts?mode=baya'); await OfficeVoices.refreshNeural();      // what the speech server offers since 2 December
    const bs = []; for (let i = 0; i < 60; i++) bs.push(OfficeVoices.pickNeural('s' + i, 'ru'));
    r.bVoices = [...new Set(bs.map((x) => x.voice))]; r.bSpeeds = [...new Set(bs.map((x) => x.speed))];
    r.bTones = [Math.min(...bs.map((x) => x.tone)), Math.max(...bs.map((x) => x.tone))];
    await fetch('/__tts?mode=on'); await OfficeVoices.refreshNeural(); OfficeVoices.useWait();
    OfficeVoices.useVoices([V('Milena', 'ru-RU', true)]);
    await fetch('/__tts?mode=down'); spoken.length = 0;
    r.downSaid = OfficeVoices.say('sess-c', 'Правлю код.');
    await new Promise((res) => setTimeout(res, 700));
    r.downSpoken = spoken.slice();
    r.after = OfficeVoices.say('sess-c', 'Читаю, разбираюсь.');               // the speech server rests for a minute
    return r;`);
  await fetch(base + '/__tts?mode=off');
  check('neural voices: a session keeps its voice, pace and tone', nv.steady, true);
  check('neural voices: the speech server\'s female voices of the language first', [nv.spread, nv.en, nv.none], [['ru-c'], 'en-a', null]);
  check('neural voices: count as voices for the switch', nv.st, 1);
  check('neural voices: the phrase goes to the office, tidied, and its clip plays with the session\'s tone',
    [nv.said, nv.asked && nv.asked.text, nv.asked && ['ru-a', 'ru-b', 'ru-c'].includes(nv.asked.voice), nv.played.length, nv.played[0] && nv.played[0].src, nv.played[0] && nv.played[0].keep, nv.spoken.length],
    ['neural', 'Жду тебя.', true, 1, '/api/tts/0123456789abcdef01234567.wav', false, 0]);
  check('neural voices: the tone stays close to the voice (0.95-1.03), the level goes to the warm chain', [nv.played[0] && nv.played[0].rate >= 0.95 && nv.played[0].rate <= 1.03, nv.played[0] && nv.played[0].vol], [true, 1]);
  check('neural voices: one warm chain on the music\'s engine, none while the sound sleeps', nv.chain, ['function', true]);
  check('neural voices: a long line never goes to the speech server', nv.long, 'novoice');
  check('neural voices: a clip that will not play falls back to the device (silent without a device voice)', [nv.failSaid, nv.failSpoken], ['neural', []]);
  check('neural voices: a late clip, the device says this line and the next one still asks the speech server',
    [nv.late1, nv.late2[0]], [['neural', ['Working on it.']], 'neural']);
  check('neural voices: three late in a row rest that language alone; an answer in time starts the count again',
    [nv.late3[0], nv.enRests, nv.ruStays, nv.inTime, nv.ruCountReset], ['neural', 'spoken', true, ['neural', []], true]);
  check('neural voices: his two Russian voices for every session, at their own pace, the tone within 0.01 of what he heard',
    [nv.xVoices, nv.xSpeeds, nv.xTones, nv.hub && [nv.hub.voice, nv.hub.speed, nv.hub.tone]],
    [['ru-baya', 'ru-kseniya'], [1], [[1.02, 1.04], [0.99, 1.01]], ['ru-baya', 1, 1.04]]);
  check('neural voices: baya alone on the speech server, every session speaks in her, at pace 1, tone 1.02-1.04',
    [nv.bVoices, nv.bSpeeds, nv.bTones], [['ru-baya'], [1], [1.02, 1.04]]);
  check('neural voices: speech server down, the device speaks, and the next line goes there at once', [nv.downSaid, nv.downSpoken, nv.after], ['neural', ['Правлю код.'], 'spoken']);

  // who does what: a session's own step from its task list, said with its name; comings and goings stay silent
  const steps = await run(`
    const r = {}, said = [];
    OfficeVoices.useVoices([]);
    r.ru = OfficeVoices.ruSpeech('Kyverno: PR #18807 в GitHub, AWS и office-steps');
    r.notes = [OfficeMusic.blipNotes('a').join(), OfficeMusic.blipNotes('a').join()];
    const all = new Set(); for (let i = 0; i < 40; i++) all.add(OfficeMusic.blipNotes('s' + i).join()); r.kinds = all.size;
    const v = mk(); v.onSay((id, line, lang) => said.push([id, line, lang])); v.start();
    v.setModel(M([{ id: 'a', name: 'Живой офис: уютный и живой', doing: 'Фразы: кто что делает', next: 'Тесты и проверка' }, { id: 'b', name: 'kyverno-18807' },
      { id: 't1', name: 'Флагман: прогон' }, { id: 't2', name: 'Флагман: ёмкость GPU' }]));
    r.p1 = v.phrase('a', null); r.p2 = v.phrase('a', null);
    r.twins = [v.phrase('t1', 'edit').split('. ')[0], v.phrase('t2', 'edit').split('. ')[0]];
    r.wait = v.phrase('a', 'waitYou'); r.arrive = v.phrase('b', 'arrive'); r.left = v.phrase('b', 'left'); r.rests = v.phrase('b', 'rests');
    r.work = v.phrase('b', 'edit');
    v.setModel(M([{ id: 'a', name: 'Живой офис: уютный и живой', doing: 'Голоса: живее', next: '' }, { id: 'b', name: 'kyverno-18807' }]));
    r.step = v.phrase('a', 'step');
    r.feed = v.events().slice(0, 3).map((e) => [e.label, e.text]);
    v.setModel(M([{ id: 'a', name: 'Живой офис: уютный и живой', state: 'idle' }, { id: 'b', name: 'kyverno-18807' }]));
    r.done = v.phrase('a', 'done');
    await new Promise((res) => setTimeout(res, 1500));
    r.said = said.slice(); v.stop();
    OfficeView.setLang('ru', false);                                        // a Russian screen speaks only Russian
    const w = mk(), wsaid = []; w.onSay((id, line, lang) => wsaid.push([id, line, lang])); w.start();
    w.setModel(M([{ id: 'e', name: 'Oxy: ключ Gemini', doing: 'Rotate the Gemini key', next: 'Run the tests' }, { id: 'f', name: 'Живой офис', doing: 'Голоса: только русский' }]));
    r.ruShown = w.textOf('e', null, Date.now()); r.ruSaid = w.phrase('e', null); r.ruThink = w.phrase('e', 'think'); r.ruStep = w.phrase('f', null);
    w.setModel(M([{ id: 'e', name: 'Oxy: ключ Gemini', doing: 'Push the fix' }, { id: 'f', name: 'Живой офис', doing: 'Голоса: только русский' }]));
    await new Promise((res) => setTimeout(res, 1500));
    r.ruQueued = wsaid.filter(([id]) => id === 'e'); w.stop();
    OfficeView.setLang('en', false);
    return r;`);
  check('steps: a Russian voice gets the Russian sound of Latin names, acronyms letter by letter', steps.ru, 'киверно: пи-ар номер 18807 в гитхаб, эй-дабл-ю-эс и офис-стэпс');
  check('steps: each session has its own two notes, and they differ', [steps.notes[0] === steps.notes[1], steps.kinds >= 12], [true, true]);
  check('steps: who and what it does, in the step\'s language, and what comes next every other time',
    [steps.p1.startsWith('Живой офис. '), /: фразы: кто что делает\./.test(steps.p1), [steps.p1, steps.p2].filter((s) => s.includes('Потом: тесты и проверка.')).length], [true, true, 1]);
  check('steps: a wait says what it is about', /^Живой офис\. .*Задача: фразы: кто что делает\.$/.test(steps.wait), true);
  check('steps: comings, goings and rests are not said aloud', [steps.arrive, steps.left, steps.rests], ['', '', '']);
  check('steps: without a step, the name (short, no number) and the kind of work', /^kyverno\. /.test(steps.work), true);
  check('steps: two names with the same start keep what tells them apart', steps.twins, ['Flagman, progon', 'Flagman, yomkost GPU']);   // an English phrase: the name in Latin letters
  check('steps: a new step is news, said with its frame, and the feed shows it', [/^Живой офис\. (Теперь|Берусь|Следующий шаг): голоса: живее\.$/.test(steps.step),
    steps.feed.some(([l, t]) => l === 'step' && t === 'Голоса: живее')], [true, true]);
  check('steps: done says what was finished', /^Живой офис\. (Готово|Сделал|Закончил): голоса: живее\.$/.test(steps.done), true);
  check('steps: the dialog says the queued step aloud, with the phrase\'s language', steps.said.length > 0 && /^Живой офис\. .*голоса: живее\.$/.test(steps.said[0][1]) && steps.said[0][2], 'ru');
  check('steps: a Russian screen shows an English step in a Russian frame, says the kind of work in Russian, a Russian step whole',
    [/^(Сейчас|Занят|Делаю): Rotate the Gemini key\./.test(steps.ruShown), /^Oxy\. (Работаю|Занят делом|Продолжаю)\.$/.test(steps.ruSaid), steps.ruThink,
      /^Живой офис\. (Сейчас|Занят|Делаю): голоса: только русский\.$/.test(steps.ruStep)], [true, true, '', true]);
  check('steps: on a Russian screen the dialog hands every line to the Russian voice, an English step included',
    [steps.ruQueued.length > 0, steps.ruQueued.every(([, line, lang]) => lang === 'ru' && !/[a-z]{3,}/i.test(line.replace(/^Oxy\. /, '')))], [true, true]);

  // looks made from layers: a new page whose art carries a (made-up) sheet of layers
  await send('Page.navigate', { url: base + '/parts.html' });
  for (let i = 0; i < 50 && !(await run('return !!window.ready;').catch(() => false)); i++) await sleep(200);
  await run(`window.mk = () => { const c = document.createElement('canvas'); c.style.cssText = 'width:960px;height:540px;display:block'; document.body.appendChild(c); return OfficeView.create(c, {}); };
    window.M = (list) => ({ now: Date.now(), servers: [], people: list.map((x) => Object.assign({ name: 'Session ' + x.id, zone: 'fleet', state: 'work', helpers: 0 }, x)) });
    return true;`);
  const looks = await run(`
    const r = {}, ids = Array.from({ length: 24 }, (_, i) => 's' + i.toString(16).padStart(15, '0'));
    const v = mk(); v.setModel(M(ids.map((id) => ({ id }))));
    const first = ids.map((id) => v.lookPrint(id));
    r.kinds = new Set(first).size;
    const outfit = new Set(), hair = new Set();
    ids.forEach((id) => { v.lookColours(id, 0, 24, 16, 8).forEach((c) => outfit.add(c)); v.lookColours(id, 0, 8, 16, 4).forEach((c) => hair.add(c)); });
    r.outfit = ['102030', '304050'].map((c) => outfit.has(c)); r.hair = ['ff0000', '00ff00'].map((c) => hair.has(c));
    const w = mk(); w.setModel(M(ids.slice().reverse().map((id) => ({ id }))));     // another screen, another order: the same looks
    r.sameElsewhere = ids.every((id, i) => w.lookPrint(id) === first[i]);
    v.setModel(M(ids.slice(1).map((id) => ({ id })).concat([{ id: ids[0], state: 'away' }]))); v.advance(120);
    w.setModel(M(ids.slice(1).map((id) => ({ id })).concat([{ id: ids[0], state: 'away' }]))); w.advance(120);
    r.left = !v.people.has(ids[0]) && !w.people.has(ids[0]);
    v.setModel(M(ids.slice(1).map((id) => ({ id })).concat([{ id: 'newcomer000000a' }])));   // takes the freed row
    v.setModel(M(ids.slice(1).map((id) => ({ id })).concat([{ id: 'newcomer000000a' }, { id: ids[0] }])));
    r.sameAgain = v.lookPrint(ids[0]) === first[0];
    r.othersKept = ids.slice(1).every((id, i) => v.lookPrint(id) === first[i + 1]);
    const p = v.people.get(ids[0]); r.skin = v.skinOf(p.look);
    const fx = v.faces().getContext('2d'), faceHair = (id) => { const d = fx.getImageData(5, v.people.get(id).look * 32 + 3, 1, 1).data; return ((d[0] << 16) | (d[1] << 8) | d[2]).toString(16).padStart(6, '0'); };
    r.faceMatches = ids.slice(1).every((id) => v.lookColours(id, 0, 9, 1, 1)[0] === faceHair(id));
    r.faceSkin = (() => { const d = fx.getImageData(5, p.look * 32 + 20, 1, 1).data; return [d[0], d[1], d[2]]; })();
    return r;`);
  check('looks: a session wears a look made from layers, and they differ', looks.kinds >= 4, true);
  check('looks: outfit and hair come in their colour swaps', [looks.outfit, looks.hair], [[true, true], [true, true]]);
  check('looks: the same id wears the same look on another screen', looks.sameElsewhere, true);
  check('looks: a session that comes back wears its look again, the others keep theirs', [looks.left, looks.sameAgain, looks.othersKept], [true, true, true]);
  check('looks: the raised hand takes the look\'s skin', looks.skin, 'rgb(192,128,96)');
  check('looks: the dialog portrait wears the same skin and hair colour as the figure', [looks.faceMatches, looks.faceSkin], [true, [192, 128, 96]]);
  const screens = await run(`
    const v = mk(), at = (o, on) => [0, 0.4, 0.8, 1.2, 1.6, 2.0].map((t) => v.screenColours(Object.assign({ id: 'scr' }, o), on, t));
    const flat = (a) => [...new Set(a.flat())].sort();
    return { web: flat(at({ state: 'work', action: 'browser' }, true)), run: flat(at({ state: 'work', action: 'run' }, true)),
      edit: flat(at({ state: 'work', action: 'edit' }, true)), wait: flat(at({ state: 'wait' }, false)), off: flat(at({ state: 'idle' }, false)) };`);
  check('screens: the browser scrolls the pack\'s page', screens.web.includes('9bc246') && screens.web.includes('ebe4f2'), true);
  check('screens: the terminal shows green output on dark', screens.run.includes('6fe39a') && screens.run.includes('1b2030'), true);
  check('screens: editing shows code in colours', screens.edit.filter((c) => ['7fd1ff', 'c3e88d', 'f78c6c', 'ffcb6b', 'c792ea'].includes(c)).length >= 2, true);
  check('screens: a wait shows an amber prompt, an idle desk a dark screen', [screens.wait.includes('ffb347'), screens.off], [true, ['232838']]);
  // themes: eras of the same office. The people, places and signals stay; T, ?theme=, the config's default, and time travel,
  // which is off until someone turns it on (the hourglass, Shift+T, ?travel=, ?theme=travel, the config's "default": "travel")
  const themes = await run(`
    const c = OfficeView, r = {}, v = mk(), flat = (a) => [...new Set(a.flat())].sort();
    const at = (o, on) => [0, 0.4, 0.8, 1.2, 1.6, 2.0].map((t) => v.screenColours(Object.assign({ id: 'scr' }, o), on, t));
    localStorage.removeItem('office.theme'); localStorage.removeItem('office.travel');
    v.setModel(M([{ id: 'a', state: 'wait', wait: 'permission' }, { id: 'b', state: 'work', action: 'edit' }, { id: 'c', state: 'work', action: 'run', zone: 'hub' }]));
    r.start = [c.theme(), c.themeNow(), c.travel(), c.themes, c.eras];
    r.per = {};
    ['neon', 'mainframe', 'cubicles', 'cozy'].forEach((th, i) => {
      c.setTheme(th);
      r.per[th] = { id: c.themeNow(), wait: flat(at({ state: 'wait' }, false)).includes('ffb347'), offAmber: flat(at({ state: 'idle' }, false)).includes('ffb347'),
        edit: flat(at({ state: 'work', action: 'edit' }, true)).length, run: flat(at({ state: 'work', action: 'run' }, true)).length,
        look: v.lookPrint('a'), drawn: v.frameAt(10 + i) && v.frameAt(10.5 + i) };
    });
    r.aliases = [c.setTheme('1970s') && c.themeNow(), c.setTheme('90s') && c.themeNow(), c.setTheme('today') && c.themeNow(), c.setTheme('nope')];
    // T: one step per press however many offices listen, the eras only; the choice is kept; time travel stays off
    c.setTheme('cozy');
    const key = (k, shiftKey) => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: !!shiftKey })); return c.theme(); };
    r.keys = [key('t'), key('T'), key('е'), key('Е'), key('t')];
    r.kept = [JSON.parse(localStorage.getItem('office.theme')).id, c.travel()];
    // the config's default: it wins over a choice made under another default, a choice made under it wins over it; its pace
    // alone turns nothing on (the quick start writes {"default": "cozy", "every_min": 10})
    c.setTheme('cozy', true);
    const withTheme = (th) => { const m = M([{ id: 'a' }]); m.theme = th; v.setModel(m); return c.theme(); };
    r.cfg = [withTheme({ default: 'neon' }), (c.setTheme('mainframe', true), withTheme({ default: 'neon' })), withTheme({ default: 'cubicles', every_min: 15 }), v.themeState().every, c.travel()];
    r.quick = [withTheme({ default: 'cozy', every_min: 10 }), c.travel()];
    // "default": "travel" turns it on; the hourglass (Shift+T) turns it off, and that choice holds under that config
    localStorage.removeItem('office.theme'); localStorage.removeItem('office.travel');
    r.cfgTravel = [withTheme({ default: 'travel', every_min: 10 }), c.travel()];
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'T', shiftKey: true }));
    r.shiftT = [c.travel(), JSON.parse(localStorage.getItem('office.travel'))];
    r.again = [(withTheme({ default: 'neon' }), c.travel()), (withTheme({ default: 'travel', every_min: 10 }), c.travel())];
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Е', shiftKey: true }));   // a Russian layout
    r.shiftRu = c.travel();
    withTheme({ default: 'cozy', every_min: 10 });
    localStorage.setItem('office.theme', JSON.stringify({ id: 'travel', over: 'cozy' })); localStorage.removeItem('office.travel');   // what 1.2's T kept
    withTheme({ default: 'cozy' }); withTheme({ default: 'cozy', every_min: 10 });
    r.old = [c.theme(), c.travel()];
    localStorage.removeItem('office.theme'); localStorage.removeItem('office.travel'); withTheme(null);
    // time travel on a clock of its own: the next era at its time, a jump that switches part way through, the whole round
    let now = 1e12; c.themeClock = () => now;
    c.setTheme('mainframe'); c.setTravel(true);
    const every = v.themeState().every;
    r.travel0 = [c.theme(), c.themeNow(), c.travel()];
    now += every + 10; c.themeTick();
    const j = c.themeJump(); r.jump = [!!j, j && j.from, j && j.to, c.themeNow()];
    r.jumpDrawn = v.frameAt(20);
    now += 800; c.themeTick(); r.mid = [c.themeNow(), !!c.themeJump()];
    now += 1000; c.themeTick(); r.after = [c.themeNow(), !!c.themeJump()];
    const seen = [c.themeNow()];
    for (let i = 0; i < 4; i++) { now += every; c.themeTick(); now += 2000; c.themeTick(); seen.push(c.themeNow()); }
    r.round = seen;
    // T while it travels: the next era at once, and the travel goes on from there
    r.tWhile = [key('t'), c.travel()];
    now += 2000; c.themeTick(); const t1 = c.themeNow();
    now += every; c.themeTick(); now += 2000; c.themeTick(); r.tWhile.push(t1, c.themeNow());
    // the hourglass off: the era on screen stays, however long
    r.off = [c.setTravel(false), c.themeNow()];
    now += every * 5; c.themeTick(); r.off.push(c.themeNow(), !!c.themeJump());
    c.themeClock = null; c.setTheme('cozy'); localStorage.removeItem('office.theme'); localStorage.removeItem('office.travel');
    r.end = [c.theme(), c.themeNow(), c.travel(), flat(at({ state: 'idle' }, false))];
    return r;`);
  check('themes: cozy by default and no time travel; four themes and time travel by name; the eras in their order', themes.start,
    ['cozy', 'cozy', false, ['cozy', 'neon', 'mainframe', 'cubicles', 'travel'], ['mainframe', 'cubicles', 'cozy', 'neon']]);
  check('themes: a wait is the same amber prompt in every era, and only a wait', ['neon', 'mainframe', 'cubicles', 'cozy'].map((t) => [themes.per[t].wait, themes.per[t].offAmber]),
    [[true, false], [true, false], [true, false], [true, false]]);
  check('themes: code in colours and terminal lines on every era\'s monitor', ['neon', 'mainframe', 'cubicles', 'cozy'].every((t) => themes.per[t].edit >= 3 && themes.per[t].run >= 2), true);
  check('themes: the people wear the same looks in every theme', new Set(['neon', 'mainframe', 'cubicles', 'cozy'].map((t) => themes.per[t].look)).size, 1);
  check('themes: every theme draws its frames', ['neon', 'mainframe', 'cubicles', 'cozy'].map((t) => [themes.per[t].id, themes.per[t].drawn]),
    [['neon', true], ['mainframe', true], ['cubicles', true], ['cozy', true]]);
  check('themes: names from the URL and their aliases; an unknown one is refused', themes.aliases, ['mainframe', 'cubicles', 'cozy', false]);
  check('themes: T (Е) goes through the four eras and back, one step a press, and never turns time travel on', themes.keys, ['neon', 'mainframe', 'cubicles', 'cozy', 'neon']);
  check('themes: the browser keeps a choice made by key', themes.kept, ['neon', false]);
  check('themes: the config\'s default wins over an older choice, a choice made under it wins until it changes; its pace too, and no travel', themes.cfg,
    ['neon', 'mainframe', 'cubicles', 15 * 60000, false]);
  check('travel: the quick start\'s config (cozy, 10 minutes) stays in its era', themes.quick, ['cozy', false]);
  check('travel: the config\'s "default": "travel" turns it on', themes.cfgTravel, ['cozy', true]);
  check('travel: Shift+T turns it off and the browser keeps that under this config', themes.shiftT, [false, { on: false, over: 'travel' }]);
  check('travel: another config decides by itself; back to it, the kept choice holds', themes.again, [false, false]);
  check('travel: Shift+Е on a Russian layout too', themes.shiftRu, true);
  check('travel: a browser that kept 1.2\'s "travel" from T still travels', themes.old, ['cozy', true]);
  check('travel: starts in the era on screen', themes.travel0, ['mainframe', 'mainframe', true]);
  check('travel: at its time a jump starts from this era to the next, and draws', [themes.jump, themes.jumpDrawn], [[true, 'mainframe', 'cubicles', 'mainframe'], true]);
  check('travel: the jump switches the era part way through and ends', [themes.mid, themes.after], [['cubicles', true], ['cubicles', false]]);
  check('travel: the whole round, the 1990s, today, tomorrow, the 1970s and on', themes.round, ['cubicles', 'cozy', 'neon', 'mainframe', 'cubicles']);
  check('travel: T while it travels goes to the next era at once, and the travel goes on from there', themes.tWhile, ['cozy', true, 'cozy', 'neon']);
  check('travel: off, the era on screen stays', themes.off, [false, 'neon', 'neon', false]);
  check('themes: back to cozy, the screens as before', themes.end, ['cozy', 'cozy', false, ['232838']]);
  const lines = await run(`
    const v = mk(), day = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10), r = {}, t0 = 1e7;
    v.setModel(M([{ id: 'm', name: 'Fleet: triage', state: 'work', action: 'edit', now: 'Sorting new issues', note: 'a review', updated: day(0) },
      { id: 'o', name: 'Flagship', state: 'wait', wait: 'input', now: 'Old line', note: 'an old need', updated: day(5) },
      { id: 'w', name: 'Site', state: 'wait', wait: 'input', now: 'Fresh line', note: 'a look at the cover', updated: day(1) },
      { id: 'x', name: 'No line', state: 'work', action: 'run' }]));
    r.first = v.textOf('m', null, t0); r.soon = v.textOf('m', null, t0 + 60000); r.later = v.textOf('m', null, t0 + 900001);
    r.changed = v.textOf('m', 'newMap', t0 + 900002); r.event = v.textOf('m', 'done', t0 + 900003);
    r.stale = v.textOf('o', null, t0); r.staleNeed = v.textOf('o', 'waitYou', t0 + 1000);
    r.freshNeed = v.textOf('w', 'waitYou', t0); r.noLine = v.textOf('x', null, t0);
    const d = new Date(Date.now() - 5 * 86400000); r.date = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()] + ' ' + d.getUTCDate();
    return r;`);
  check('lines: the map line shows, then not again for 15 minutes; live phrases in between', [lines.first, EN_WORK.concat(['Editing code.', 'Making changes.', 'Rewriting a piece of code.', 'In the editor.']).includes(lines.soon), lines.later], ['Sorting new issues', true, 'Sorting new issues']);
  check('lines: a new map line shows at once; an event says its phrase', [lines.changed, ['Done!', 'Finished.', 'Done, have a look.'].includes(lines.event)], ['Sorting new issues', true]);
  check('lines: a line older than two days carries its date', lines.stale, 'since ' + lines.date + ': Old line');
  check('lines: what a wait needs shows only while the row is fresh', [EN_WAIT.includes(lines.staleNeed), lines.freshNeed.endsWith(' a look at the cover')], [true, true]);
  check('lines: a session without a line only says what it does', ['Running commands.', 'Watching what the terminal says.', 'Running things in the terminal.'].includes(lines.noLine), true);
  // Christmas: the look from 1 December to 7 January (or forced), its tree in the lounge, carols only in the season
  const xm = await run(`
    const r = {}, v = mk();
    v.setModel(M([{ id: 'a', name: 'Fleet: triage', state: 'work', action: 'edit' }])); v.start();
    OfficeView.xmas = true; OfficeView.hour = 21;
    await new Promise((res) => setTimeout(res, 400));
    r.on = v.xmas(); r.drawn = v.stats.frames > 0;
    OfficeView.xmas = false; await new Promise((res) => setTimeout(res, 300)); r.off = v.xmas().on; v.stop();
    OfficeView.xmas = null; OfficeView.hour = null;
    r.byDate = v.xmas().on === ([11].includes(new Date().getMonth()) || (new Date().getMonth() === 0 && new Date().getDate() <= 7));
    const l = ['cozy-lofi.mp3', 'xmas-jingle.mp3', 'slow-jazz.mp3', 'xmas-snow.mp3'];
    r.out = OfficeMusic.playlist(l, false); r.in = OfficeMusic.playlist(l, true).sort(); r.only = OfficeMusic.playlist(['xmas-a.mp3'], false);
    r.mixed = OfficeMusic.mixIn(['a', 'b', 'c'], ['x', 'y']);
    return r;`);
  check('christmas: forced on, the lounge has its tree and the scene draws', [xm.on.on, !!xm.on.tree, xm.on.windows > 0, xm.drawn], [true, true, true, true]);
  check('christmas: forced off, and by date (1 December to 7 January) otherwise', [xm.off, xm.byDate], [false, true]);
  check('christmas: carols (xmas-*) play only in the season, the rest always, never an empty list',
    [xm.out, xm.in, xm.only], [['cozy-lofi.mp3', 'slow-jazz.mp3'], ['cozy-lofi.mp3', 'slow-jazz.mp3', 'xmas-jingle.mp3', 'xmas-snow.mp3'], ['xmas-a.mp3']]);
  check('christmas: in the season a carol comes every other track', xm.mixed, ['x', 'a', 'y', 'b', 'c']);
  // the wire panel: the last datagrams as they came, totals, the fields, what never leaves; today's counts; rooms; compaction
  const wire = await run(`
    const r = {}, v = mk(), now = Date.now();
    OfficeView.setLang('en', false);
    const m = M([{ id: 'w1', name: 'Checkout: retries', state: 'work', action: 'edit' }, { id: 'w2', name: 'Data: report', state: 'tidy' }]);
    m.wire = { accepted: 1234, bytes: 1234 * 214, since: now - 2 * 3600e3, refused: 3,
      recent: [{ at: now - 4000, sid: 'w1', ev: 'PreToolUse', kind: 'edit', wait: null, bytes: 214, delay: 3 },
               { at: now - 1000, sid: 'w2', ev: 'PreCompact', kind: null, wait: null, bytes: 214, delay: 5 },
               { at: now - 500, sid: 'gone', ev: 'Notification', kind: null, wait: 'permission', bytes: 222, delay: 2 }] };
    m.rooms = { flagship: { en: 'Checkout', ru: 'Оплата' }, fleet: { ru: 'Мобайл' } };
    v.setModel(m);
    r.none = v.wireRows().length;
    v.setStats({ day: '2026-12-03', sessions_active: 14, compactions: 3, waits_for_you: { count: 3, seconds: [40, 12, 90] },
      events_by_kind: { edit: 10, run: 5 }, delivery_ms: { p50: 3, p95: 10 } });
    r.rows = v.wireRows();
    r.rooms = [v.roomTitle('flagship'), v.roomTitle('fleet'), v.roomTitle('hub')];
    OfficeView.setLang('ru', false); r.roomsRu = [v.roomTitle('flagship'), v.roomTitle('fleet')]; r.ruSum = v.wireRows()[0]; OfficeView.setLang('en', false);
    r.toggle = [v.wireState(), v.wireToggle(), v.wireToggle()];
    r.bubble = v.textOf('w2', null, now);
    r.aloud = v.phrase('w2', null);
    v.setModel(M([{ id: 'w1', name: 'Checkout: retries', state: 'work', action: 'edit' }, { id: 'w2', name: 'Data: report', state: 'work', action: 'read' }]));
    v.setModel(M([{ id: 'w1', name: 'Checkout: retries', state: 'work', action: 'edit' }, { id: 'w2', name: 'Data: report', state: 'tidy' }]));
    r.feed = v.events()[0] && [v.events()[0].id, v.events()[0].label];
    return r;`);
  check('wire: totals, then the newest datagram first with its event, size and delay; a sender gone keeps its line without a name', wire.rows.slice(0, 4),
    ['1,234 datagrams · 258 KB · in 2 h · refused 3', '1 s — Notification permission · 222 B · 2 ms', '1 s · Data: report — PreCompact · 214 B · 5 ms', '4 s · Checkout: retries — PreToolUse edit · 214 B · 3 ms']);
  check('wire: the fields and what never leaves the machine', [wire.rows.includes('fields: v t host sid proj ev kind wait'), wire.rows.includes('never: tool input, commands, paths, prompts, output')], [true, true]);
  check('wire: today\'s counts from the stats, the median wait and the delivery', wire.rows.slice(-4),
    ['TODAY', '14 sessions · 15 tool calls · 3 compactions', 'waited for you 3 times, median 40 s', 'delivery p50 3 ms, p95 10 ms']);
  check('wire: without the day\'s counts no TODAY part', wire.none, 6);
  check('wire: Russian words and plural forms', wire.ruSum, '1 234 датаграммы · 258 KB · за 2 ч · отклонено 3');
  check('wire: I toggles it and the browser keeps the choice', wire.toggle, [false, true, false]);
  check('rooms: the config names a room, in the screen\'s language, else the other one, else the page\'s own', [wire.rooms, wire.roomsRu], [['Checkout', 'Мобайл', 'HQ'], ['Оплата', 'Мобайл']]);
  check('compaction: the bubble says it tidies up, the voice keeps quiet, the feed notes it', [wire.bubble, wire.aloud, wire.feed],
    [wire.bubble, '', ['w2', 'tidy']]);   // the bubble is checked against its phrases below
  check('compaction: one of its phrases', ['Tidying up my notes.', 'Compacting my context, one moment.', 'Sorting the papers on my desk.'].includes(wire.bubble), true);
  // the voices' own level: the music's until moved by hand, then its own; the bell rings at it; the night keeps 0.7
  await fetch(base + '/__tts?mode=off');
  const vv = await run(`
    const r = {}, V = (name, lang, local) => ({ name, lang, localService: local, voiceURI: name, default: false }), got = [];
    localStorage.removeItem('office.voiceVol');
    OfficeVoices.useVoices([V('Samantha', 'en-US', true)]); await OfficeVoices.refreshNeural();
    window.SpeechSynthesisUtterance = function (t) { this.text = t; }; speechSynthesis.speak = (u) => got.push(Math.round(u.volume * 100) / 100);
    dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    const m = () => OfficeMusic.state().vol, v = () => OfficeVoices.state().vol, round = (x) => Math.round(x * 100) / 100;
    r.def = [v() === m(), OfficeVoices.own()];
    const m0 = m();
    OfficeVoices.louder(); r.up = [round(v() - m0), OfficeVoices.own(), m() === m0];
    OfficeMusic.quieter(); r.apart = round(v() - m0); OfficeMusic.louder();
    for (let i = 0; i < 12; i++) OfficeVoices.quieter();
    r.floor = [v(), OfficeVoices.say('s1', 'Done.', 'en')];
    for (let i = 0; i < 3; i++) OfficeVoices.louder();
    r.bell = [round(OfficeVoices.level()), round(OfficeMusic.bellGain())];
    OfficeView.hour = 13; OfficeVoices.say('s1', 'Done.', 'en'); await new Promise((res) => setTimeout(res, 600));
    OfficeView.hour = 23; OfficeVoices.say('s2', 'Done again.', 'en'); await new Promise((res) => setTimeout(res, 600));
    r.spoken = got.slice(); OfficeView.hour = null;
    localStorage.removeItem('office.voiceVol'); r.back = v() === m();
    return r;`);
  check('voices: their level is the music\'s until moved by hand', vv.def, [true, false]);
  check('voices: up a tenth on their own, the music stays; the music moves, the voices stay', [vv.up, vv.apart], [[0.1, true, true], 0.1]);
  check('voices: down to nothing, and then silent', vv.floor, [0, 'quiet']);
  check('voices: the waiting bell rings at the voices\' level (0.3: 0.09, gain 0.126)', vv.bell, [0.09, 0.13]);
  check('voices: they speak at their level, at night 0.7 of it', vv.spoken, [0.3, 0.21]);
  check('voices: without a level of their own they follow the music again', vv.back, true);
  // the top bar of the real page: two buttons for the voices' level, by the voice switch, and up, down, 8, 2 move it
  const bar = await run(`
    const f = document.createElement('iframe'); f.style.cssText = 'width:1920px;height:1080px'; f.src = '/index.html?demo&still&lang=de'; document.body.appendChild(f);
    await new Promise((res) => { f.onload = res; }); await new Promise((res) => setTimeout(res, 1500));
    const W = f.contentWindow, D = f.contentDocument, r = {};
    W.localStorage.removeItem('office.voiceVol');
    const btns = [...D.querySelectorAll('#ctl button')].map((x) => x.getAttribute('aria-label'));
    r.titles = btns.filter((t) => /Stimmen (leiser|lauter)/.test(t));
    const key = (k) => { W.dispatchEvent(new W.KeyboardEvent('keydown', { key: k })); return W.OfficeVoices.state().vol; };
    const a = W.OfficeVoices.state().vol, up = key('ArrowUp'), up2 = key('8'), dn = key('2'), dn2 = key('ArrowDown');
    r.keys = [Math.round((up - a) * 10), Math.round((up2 - a) * 10), Math.round((dn - a) * 10), Math.round((dn2 - a) * 10)];
    D.querySelectorAll('#ctl button')[btns.findIndex((t) => /Stimmen lauter/.test(t))].click(); r.click = Math.round((W.OfficeVoices.state().vol - a) * 10);
    const hud = D.getElementById('hud'); r.oneLine = [...hud.children].reduce((w, c) => w + c.getBoundingClientRect().width, 0) <= hud.clientWidth;
    W.localStorage.removeItem('office.voiceVol'); f.remove();
    return r;`);
  check('voices: two buttons for their level, titled in the screen\'s language', bar.titles, ['Stimmen leiser (↓, 2)', 'Stimmen lauter (↑, 8)']);
  check('voices: up and 8 raise them a tenth, down and 2 lower them; the button too', [bar.keys, bar.click], [[1, 2, 1, 0], 1]);
  check('voices: the top bar still on one line with the two buttons', bar.oneLine, true);
  // a phone held upright: the waits stay in the bar, the buttons go into a menu, the building fills the height and the camera follows
  const phone = await run(`
    const f = document.createElement('iframe'); f.style.cssText = 'width:390px;height:844px;border:0'; f.src = '/index.html?demo&still&lang=en'; document.body.appendChild(f);
    await new Promise((res) => { f.onload = res; }); await new Promise((res) => setTimeout(res, 1500));
    const W = f.contentWindow, D = f.contentDocument, r = {}, shown = (el) => !!el && W.getComputedStyle(el).display !== 'none';
    W.__fitHud();
    const hud = D.getElementById('hud');
    r.bar = [D.body.classList.contains('narrow'), shown(D.getElementById('c-wait')), shown(D.getElementById('ctl-more')), shown(D.getElementById('ctl')),
      [...hud.children].reduce((w, c) => w + c.getBoundingClientRect().width, 0) <= hud.clientWidth];
    D.getElementById('ctl-more').click(); r.open = [shown(D.getElementById('ctl')), D.getElementById('ctl-more').getAttribute('aria-expanded'), D.getElementById('ctl-more').getAttribute('aria-label')];
    D.getElementById('c').dispatchEvent(new W.PointerEvent('pointerdown', { bubbles: true })); r.closed = shown(D.getElementById('ctl'));
    await new Promise((res) => setTimeout(res, 1500));
    const pk = W.__office.peek(); r.fill = pk.scene.h * pk.scale > (pk.vh / pk.dpr) * 0.5 && pk.scale > pk.scene.fit * 1.5;
    f.style.width = '1920px'; f.style.height = '1080px'; await new Promise((res) => setTimeout(res, 300)); W.__fitHud();
    r.tv = [D.body.classList.contains('narrow'), shown(D.getElementById('ctl')), shown(D.getElementById('ctl-more'))];
    f.remove();
    return r;`);
  check('phone: upright, the bar keeps the waits and a menu button, on one line', phone.bar, [true, true, true, false, true]);
  check('phone: the menu opens under it and a tap elsewhere closes it', [phone.open, phone.closed], [[true, 'true', 'menu'], false]);
  check('phone: the building fills the height, the camera on, not a thin strip', phone.fill, true);
  check('phone: on a TV the same page has its buttons in the bar again', phone.tv, [false, true, false]);
  // the theme button names the era on screen, so a TV shows which one it is: a year and a name, in the screen's language
  const era = await run(`
    const f = document.createElement('iframe'); f.style.cssText = 'width:1920px;height:1080px;border:0'; f.src = '/index.html?demo&still&lang=en&date=2026-05-20'; document.body.appendChild(f);
    await new Promise((res) => { f.onload = res; }); await new Promise((res) => setTimeout(res, 1500));
    const W = f.contentWindow, D = f.contentDocument, r = [], btn = () => D.querySelector('[data-k=theme]').textContent, wait = (ms) => new Promise((res) => setTimeout(res, ms));
    for (const id of ['cozy', 'neon', 'mainframe', 'cubicles']) { W.OfficeView.setTheme(id); await wait(1200); r.push(btn()); }
    W.OfficeView.setLang('ru', false); await wait(300); r.push(btn());
    W.__fitHud(); const hud = D.getElementById('hud'); r.push([...hud.children].reduce((w, c) => w + c.getBoundingClientRect().width, 0) <= hud.clientWidth);
    W.OfficeView.setLang('en', false); W.OfficeView.setTheme('cozy'); f.remove();
    return r;`);
  check('era: the theme button says the year and the era, in the screen\'s language; the bar stays one line', era,
    ['2026 · Today', '2077 · Neon', '1975 · Mainframe', '1995 · Cubicles', '1995 · Кубиклы', true]);
  // the hourglass beside the era: off by default, a click turns time travel on and the browser keeps it; on a phone, the menu's top row
  const glass = await run(`
    const f = document.createElement('iframe'); f.style.cssText = 'width:1920px;height:1080px;border:0'; f.src = '/index.html?demo&still&lang=ru'; document.body.appendChild(f);
    await new Promise((res) => { f.onload = res; }); await new Promise((res) => setTimeout(res, 1500));
    const W = f.contentWindow, D = f.contentDocument, r = {}, b = () => D.querySelector('[data-k=travel]'), wait = (ms) => new Promise((res) => setTimeout(res, ms));
    W.localStorage.removeItem('office.travel');
    r.start = [!!b(), b().getAttribute('aria-label'), b().getAttribute('aria-pressed'), W.OfficeView.travel()];
    b().click(); await wait(100);
    r.on = [W.OfficeView.travel(), b().getAttribute('aria-pressed'), JSON.parse(W.localStorage.getItem('office.travel')).on];
    b().click(); await wait(100);
    r.off = [W.OfficeView.travel(), b().getAttribute('aria-pressed')];
    W.__fitHud(); const hud = D.getElementById('hud'); r.oneLine = [...hud.children].reduce((w, c) => w + c.getBoundingClientRect().width, 0) <= hud.clientWidth;
    f.style.width = '390px'; f.style.height = '844px'; await wait(300); W.__fitHud(); D.getElementById('ctl-more').click(); await wait(100);
    const th = D.querySelector('[data-k=theme]').getBoundingClientRect(), tr = b().getBoundingClientRect();
    r.phone = [Math.abs(th.top - tr.top) < 2, tr.left > th.left, D.querySelectorAll('#ctl button').length > 8 && [...D.querySelectorAll('#ctl button')].every((x) => x === b() || x.getBoundingClientRect().top >= tr.top - 1)];
    W.localStorage.removeItem('office.travel'); W.localStorage.removeItem('office.theme'); f.remove();
    return r;`);
  check('travel: the hourglass by the era, titled in the screen\'s language, off by default', glass.start, [true, 'эпохи меняются сами (Shift+T)', 'false', false]);
  check('travel: a click turns it on and the browser keeps it; again, off', [glass.on, glass.off], [[true, 'true', true], [false, 'false']]);
  check('travel: the top bar stays one line with the hourglass', glass.oneLine, true);
  check('travel: on a phone the era and its hourglass are the menu\'s top row', glass.phone, [true, true, true]);
  // the free set's people are drawn on the canvas: the same person in another look changes the picture at their place
  const drawn = await run(`
    const v = mk(); v.setModel(M([{ id: 'a', state: 'work', action: 'edit' }])); v.advance(3); v.stop();
    const p = v.people.get('a'), c = document.querySelectorAll('canvas'), g = c[c.length - 1].getContext('2d', { willReadFrequently: true });
    const at = () => { v.frameAt(5); const k = v.peek(), S = k.scale * k.dpr, x = Math.round(p.x * S + k.offX * k.dpr), y = Math.round((p.y - 16) * S + k.offY * k.dpr);
      const d = g.getImageData(Math.max(0, x - 8 * S), Math.max(0, y - 10 * S), 16 * S, 20 * S).data; let h = 0; for (let i = 0; i < d.length; i++) h = (h * 31 + d[i]) >>> 0; return h; };
    const one = at(), look = p.look; p.look = (p.look + 1) % 8; const two = at(); p.look = look;
    return [one !== two, at() === one];`);
  check('people: the free set\'s people are drawn at their desks (another look, another picture; back again, the same)', drawn, [true, true]);
  // seasons and holidays by the office's date, in every theme; the length of the day
  const cal = await run(`
    const r = { per: {} }, v = mk();
    v.setModel(M([{ id: 'a', state: 'wait', wait: 'permission' }, { id: 'b', state: 'work', action: 'edit' }])); v.advance(2);
    const at = (d) => { OfficeView.date = d; const c = v.calendar(); return [c.season, c.hol.join(',')]; };
    OfficeView.holidays = [];
    r.dates = ['2027-01-20', '2027-04-20', '2027-07-10', '2026-10-10', '2026-10-31', '2026-12-31', '2027-01-07', '2027-01-08', '2027-02-07', '2027-02-14',
      '2027-03-28', '2027-05-02', '2027-09-13', '2028-09-12', '2026-12-03', '2026-04-12', '2026-02-17'].map(at);
    // the world's newer days, with no region
    r.world = ['2027-03-08', '2027-03-14', '2027-03-17', '2027-04-01', '2027-04-22', '2026-11-06', '2026-11-08', '2026-11-10', '2026-11-11', '2027-10-29',
      '2026-12-04', '2026-12-12', '2026-12-13', '2027-12-24', '2028-01-01', '2028-01-02', '2027-02-02', '2027-07-01', '2027-07-04', '2027-11-25'].map(at);
    // Canada and the United States: each its own days; both, both
    const reg = (rr, d) => { OfficeView.holidays = rr; return at(d)[1]; };
    const days = ['2027-02-02', '2027-05-09', '2027-06-20', '2027-07-01', '2027-07-04', '2027-10-09', '2027-10-11', '2027-10-12', '2027-11-11', '2027-11-25', '2027-11-28', '2027-11-29', '2028-05-14', '2028-10-09', '2028-11-23'];
    r.ca = days.map((d) => reg(['world', 'ca'], d)); r.us = days.map((d) => reg(['us'], d)); r.both = ['2027-11-11', '2027-02-02'].map((d) => reg(['ca', 'us'], d));
    // the candles: none by day before the first night, one at dusk, one more each night, eight at the end
    OfficeView.holidays = [];
    r.candles = [['2026-12-04', 0.1], ['2026-12-04', 0.6], ['2026-12-05', 0.1], ['2026-12-05', 0.6], ['2026-12-11', 0.6], ['2026-12-12', 0.6]].map(([d, k]) => { OfficeView.date = d; return v.calendar().lit(k); });
    // the region from the config, the address or the browser: tests set it here; the config's, when the page has nothing else
    OfficeView.holidays = null; const m0 = M([{ id: 'a' }]); m0.holidays = ['ca']; v.setModel(m0); OfficeView.date = '2027-07-01'; r.cfg = [v.calendar().reg, v.calendar().hol.join(',')];
    const m1 = M([{ id: 'a' }]); m1.holidays = null; v.setModel(m1); r.browser = v.calendar().reg.join(',') === ((/^[a-z]+[-_](ca|us)\\b/i.exec(navigator.language) || [])[1] || '').toLowerCase();
    const sky = (d, h) => { OfficeView.date = d; return v.calendar().sky(h); };
    r.day = [sky('2027-01-20', 17) > 17.4, sky('2027-07-10', 20) < 19.6, Math.abs(sky('2027-04-20', 13) - 13) < 1e-9, sky('2027-01-20', 1) === 0, sky('2027-07-10', 23.5) < 24];
    OfficeView.season = 'summer'; r.forced = [v.calendar().season, v.calendar().fall]; OfficeView.season = null;
    OfficeView.date = '2026-12-10'; OfficeView.xmas = false; r.xoff = v.calendar().hol.includes('xmas'); OfficeView.xmas = null;
    OfficeView.date = '2027-01-20'; r.fallW = v.calendar().fall;
    const dates = { winter: '2027-01-20', spring: '2027-04-20', summer: '2027-07-10', autumn: '2026-10-10', halloween: '2026-10-31', newyear: '2026-12-31',
      lunar: '2027-02-07', valentine: '2027-02-14', easter: '2027-03-28', progday: '2027-09-13', womensday: '2027-03-08', piday: '2027-03-14', stpatrick: '2027-03-17',
      aprilfools: '2027-04-01', earthday: '2027-04-22', diwali: '2026-11-08', hanukkah: '2026-12-08', groundhog: '2027-02-02', mothersday: '2027-05-09',
      fathersday: '2027-06-20', canadaday: '2027-07-01', july4: '2027-07-04', thanksgivingCa: '2027-10-11', thanksgivingUs: '2027-11-25', remembrance: '2027-11-11' };
    OfficeView.holidays = ['ca', 'us'];
    let t = 30;
    for (const th of ['cozy', 'neon', 'mainframe', 'cubicles']) {
      OfficeView.setTheme(th);
      for (const [k, d] of Object.entries(dates)) {
        OfficeView.date = d;
        const ok = [21, 13].every((h) => { OfficeView.hour = h; t += 0.5; return v.frameAt(t); });
        const at = (o) => [0, 0.4, 0.8, 1.2, 1.6, 2.0].map((dt) => v.screenColours(Object.assign({ id: 'scr' }, o), false, t + dt).join(',')).join(',');
        const wait = at({ state: 'wait' }).includes('ffb347'), idle = at({ state: 'idle' }).includes('ffb347');
        r.per[th + ':' + k] = ok && wait && !idle;
      }
    }
    OfficeView.setTheme('cozy'); localStorage.removeItem('office.theme');
    OfficeView.date = null; OfficeView.hour = null; OfficeView.holidays = null;
    return r;`);
  check('seasons: by the month, north: winter, spring, summer, autumn; holidays on their days', cal.dates, [
    ['winter', ''], ['spring', ''], ['summer', ''], ['autumn', ''], ['autumn', 'halloween'], ['winter', 'xmas,newyear'], ['winter', 'xmas'], ['winter', ''],
    ['winter', 'lunar'], ['winter', 'valentine'], ['spring', 'easter'], ['spring', 'easter'], ['autumn', 'progday'], ['autumn', 'progday'], ['winter', 'xmas'],
    ['spring', 'easter'], ['winter', 'lunar']]);
  check('holidays: the world\'s newer days on their dates, with no region', cal.world, [
    ['spring', 'womensday'], ['spring', 'piday'], ['spring', 'stpatrick'], ['spring', 'aprilfools'], ['spring', 'earthday'], ['autumn', 'diwali'], ['autumn', 'diwali'],
    ['autumn', 'diwali'], ['autumn', ''], ['autumn', 'halloween,diwali'], ['winter', 'xmas,hanukkah'], ['winter', 'xmas,hanukkah'], ['winter', 'xmas'],
    ['winter', 'xmas,hanukkah'], ['winter', 'xmas,newyear,hanukkah'], ['winter', 'xmas'], ['winter', ''], ['summer', ''], ['summer', ''], ['autumn', '']]);
  check('holidays: Canada\'s days', cal.ca, ['groundhog', 'mothersday', 'fathersday', 'canadaday', '', 'thanksgiving', 'thanksgiving', '', 'remembrance', '', '', '', 'mothersday', 'thanksgiving', '']);
  check('holidays: the United States\' days', cal.us, ['groundhog', 'mothersday', 'fathersday', '', 'july4', '', '', '', 'veterans', 'thanksgiving', 'thanksgiving', '', 'mothersday', '', 'thanksgiving']);
  check('holidays: both regions, both days', cal.both, ['remembrance,veterans', 'groundhog']);
  check('holidays: Hanukkah\'s candles, one more each night', cal.candles, [0, 1, 1, 2, 8, 8]);
  check('holidays: the regions from the config when nothing else names them', cal.cfg, [['ca'], 'canadaday']);
  check('holidays: without the config, the browser\'s language decides', cal.browser, true);
  check('seasons: dusk comes sooner in winter, later in summer; noon stays; the night stays night', cal.day, [true, true, true, true, true]);
  check('seasons: a season can be forced; Christmas can be turned off; snow falls in Christmas time', [cal.forced, cal.xoff, cal.fallW], [['summer', null], false, 'snow']);
  check('seasons: every theme draws every season and holiday by day and at night, a wait still the one amber prompt',
    Object.entries(cal.per).filter(([, ok]) => !ok).map(([k]) => k), []);
  // more languages for the screen: every word there, the next one named, plurals, dates, and English aloud
  const langs = await run(`
    const r = { per: {} }, v = mk();
    v.onSay((id, line, lang) => { r.said = [line, lang]; });
    v.setModel(M([{ id: 'a', name: 'Checkout: retries', state: 'work', action: 'run' }])); v.advance(1);
    OfficeView.setLang('en', false);
    const enHud = Object.keys(OfficeView.hud()).sort();
    for (const c of ['es', 'de', 'fr', 'pt-BR', 'zh-CN', 'ja']) {
      const got = OfficeView.setLang(c, false), H = OfficeView.hud();
      const missing = enHud.filter((k) => H[k] == null || H[k] === '');
      const aloud = v.phrase('a', 'run');
      r.per[c] = { got, missing, tip: H.langTip.includes('{next}') ? 'slot' : 'ok', btn: H.langBtn, aloudEn: /^Checkout\\. (Running commands\\.|Watching what the terminal says\\.|Running things in the terminal\\.)$/.test(aloud),
        shown: v.textOf('a', 'run', Date.now()) };
    }
    r.alias = [OfficeView.setLang('pt', false), OfficeView.setLang('zh', false), OfficeView.setLang('ZH-cn', false), OfficeView.setLang('xx', false)];
    OfficeView.setLang('fr', false); r.frPlural = [OfficeView.plural(0, ['a', 'b']), OfficeView.plural(1, ['a', 'b']), OfficeView.plural(2, ['a', 'b'])];
    OfficeView.setLang('de', false); r.deTip = OfficeView.hud().langTip;
    OfficeView.setLang('ja', false); r.jaTip = OfficeView.hud().langTip;
    OfficeView.setLang('en', false); r.enTip = OfficeView.hud().langTip;
    OfficeView.setLang('ru', false); r.ruTip = OfficeView.hud().langTip;
    OfficeView.setLang('en', false);
    return r;`);
  check('languages: Spanish, German, French, Portuguese (Brazil), Chinese, Japanese; every word of the bar there',
    Object.entries(langs.per).map(([c, x]) => [c, x.got, x.missing.length, x.tip]), [['es', 'es', 0, 'ok'], ['de', 'de', 0, 'ok'], ['fr', 'fr', 0, 'ok'], ['pt-BR', 'pt-BR', 0, 'ok'], ['zh-CN', 'zh-CN', 0, 'ok'], ['ja', 'ja', 0, 'ok']]);
  check('languages: their buttons', Object.values(langs.per).map((x) => x.btn), ['ES', 'DE', 'FR', 'PT', 'ZH', 'JA']);
  check('languages: the screen shows its own words, the voices still speak English', Object.values(langs.per).map((x) => [x.aloudEn, /^(Running|Watching)/.test(x.shown)]),
    [[true, false], [true, false], [true, false], [true, false], [true, false], [true, false]]);
  check('languages: pt, zh and any case find their tables; an unknown code is Russian as before', langs.alias, ['pt-BR', 'zh-CN', 'zh-CN', 'ru']);
  check('languages: French 0 and 1 are singular', langs.frPlural, ['a', 'a', 'b']);
  check('languages: the tip names the next language, round to Russian', [langs.deTip, langs.jaTip, langs.enTip, langs.ruTip],
    ['Sprache: Deutsch, als Nächstes Français (L)', '言語：日本語、次は Русский（L）', 'language: English, next Español (L)', 'язык: русский, следующий English (L)']);
  // the canvas and the screen: a density change without a resize event, and the slow or ?q=low size at a whole number of screen pixels
  const metrics = (w, h, d) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: d, mobile: false });
  const load = async (q) => { await send('Page.navigate', { url: base + '/t.html' + q }); await sleep(300); for (let i = 0; i < 50 && !(await run('return !!window.ready;').catch(() => false)); i++) await sleep(200); };
  const canvasOf = () => run(`const c = document.querySelector('canvas'); return [c.width, c.height, getComputedStyle(document.documentElement).getPropertyValue('--office-ui')];`);
  const full = `const c = document.createElement('canvas'); c.style.cssText = 'width:100vw;height:100vh;display:block'; document.body.appendChild(c); window.v = OfficeView.create(c, {}); v.start(); return true;`;
  await metrics(1920, 976, 1); await load('?d=1'); await run(full);
  const at1 = await canvasOf(); await metrics(1920, 976, 2); await sleep(600);
  check('screen: another density with the same window redraws at it', [at1, await canvasOf()], [[1920, 976, '16px'], [3840, 1952, '16px']]);
  await load('?q=low'); await run(full);
  check('screen: the low size is an exact half at density 2, the UI keeps its size', await canvasOf(), [1920, 976, '16px']);
  await metrics(3840, 2160, 1); await load('?q=low&w=4k'); await run(full);
  check('screen: the low size is an exact half on a 4K screen', (await canvasOf()).slice(0, 2), [1920, 1080]);
  await metrics(2133, 1200, 0.9); await load('?w=90'); await run(full);
  check('screen: a browser zoomed out to 90 % is drawn at the screen\'s own pixels', (await canvasOf()).slice(0, 2), [1920, 1080]);
  await metrics(2560, 1440, 2); await load('?w=5k'); await run(full);
  check('screen: a 5K screen, over the cap, gets an exact half', (await canvasOf()).slice(0, 2), [2560, 1440]);
  // zoom: from the whole building the first press must show something, and the way back ends at the whole building
  await metrics(1920, 833, 2); await load('?zoom=0');
  const zoom = await run(`
    ${full.replace('return true;', '')}
    v.setModel({ now: Date.now(), servers: [], people: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: 'Session ' + id, zone: 'fleet', state: 'work', action: 'edit', helpers: 0 })) }); v.advance(1);
    const A = window.OFFICE_ASSETS, was = A.cozy, step = (d) => { A.cozy = 2; v.zoomBy(d); A.cozy = was; return +localStorage.getItem('office.zoomN'); };
    const k = v.peek(), fit = k.scene.fit, size = (n) => { let d = Math.max(1, Math.round(fit * k.dpr * 1.25)) * Math.pow(1.12, n - 3); if (Math.abs(d - Math.round(d)) < d * 0.05) d = Math.round(d); return Math.max(fit, d / k.dpr); };
    const up = step(1), back = step(-1); localStorage.removeItem('office.zoomN');
    return [size(up) > fit * 1.005, up === 1 || size(up - 1) <= fit * 1.005, back];`);
  check('zoom: the first press from the whole building enlarges it, by the smallest step that does; back is the whole building', zoom, [true, true, 0]);
  // the voices hint on phones held upright: whole in every language (two lines when one is too long), and a screen without keys asks for a tap
  await metrics(1280, 960, 3); await load('?hint');
  const hint = await run(`
    const f = document.createElement('iframe'); f.style.cssText = 'width:375px;height:812px;border:0'; f.src = '/index.html?demo&still&lang=en'; document.body.appendChild(f);
    await new Promise((res) => { f.onload = res; }); await new Promise((res) => setTimeout(res, 1500));
    const W = f.contentWindow, C = W.CanvasRenderingContext2D.prototype, plain = C.fillText, r = { cut: [], wide: [], two: [], words: {} }, wait = (ms) => new Promise((res) => setTimeout(res, ms));
    let seen = []; C.fillText = function (s, x, y) { seen.push([s, x, this.measureText(s).width, this.canvas.width]); return plain.apply(this, arguments); };
    const mm = W.matchMedia, touch = (on) => { Object.defineProperty(W.navigator, 'maxTouchPoints', { value: on ? 5 : 0, configurable: true }); W.matchMedia = on ? (q) => (/coarse/.test(q) ? { matches: true, addEventListener() {}, addListener() {} } : mm.call(W, q)) : mm; };
    for (const [w, h] of [[375, 812], [360, 640], [320, 568]]) {
      f.style.width = w + 'px'; f.style.height = h + 'px'; W.__office.resize();
      for (const c of ['ru', 'en', 'es', 'de', 'fr', 'pt-BR', 'zh-CN', 'ja']) for (const on of [false, true]) {
        W.OfficeView.setLang(c, false); touch(on); const say = W.__voiceHint(); if (w === 375) (r.words[c] = r.words[c] || []).push(say);
        W.__office.say(say, 8000); await wait(60); seen = []; await wait(150);
        const parts = say.split(' '), one = seen.find((q) => q[0] === say), pair = parts.map((_, i) => [parts.slice(0, i).join(' '), parts.slice(i).join(' ')]).slice(1).map((p) => p.map((s) => seen.find((q) => q[0] === s))).find((p) => p[0] && p[1]);
        const at = [w, c, on ? 'tap' : 'key'].join(' '), got = one ? [one] : pair;
        if (!got) r.cut.push(at); else { if (!one) r.two.push(at); if (got.some((q) => q[1] < 0 || q[1] + q[2] > q[3])) r.wide.push(at); }
      }
    }
    C.fillText = plain; W.OfficeView.setLang('en', false); f.remove();
    return r;`);
  check('voices: the hint is whole on phones in all eight languages, never an ellipsis', [hint.cut, hint.wide], [[], []]);
  check('voices: a line too long for a phone becomes two', [hint.two.includes('375 es key'), hint.two.includes('375 de tap'), hint.two.includes('375 en key')], [true, true, false]);
  check('voices: a screen without keys asks for a tap, one with keys for a key', [hint.words.en, hint.words.ru], [['voices: press any key', 'voices: tap the screen'], ['голоса: нажми любую кнопку', 'голоса: коснись экрана']]);
  check('voices: every language has its own two hints', new Set(Object.values(hint.words).flat()).size, 16);
  // one zoom for the whole office: Cmd or Ctrl with + and - moves the rooms, the words over them, the bar and the dialog together, and not the browser
  await metrics(1920, 833, 2); await load('?together');
  const one = await run(`
    localStorage.removeItem('office.zoomN'); localStorage.removeItem('office.ui');
    const A = window.OFFICE_ASSETS, was = A.cozy; A.cozy = 2;
    ${full.replace('return true;', '')}
    v.setModel({ now: Date.now(), servers: [], people: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: 'Session ' + id, zone: 'fleet', state: 'work', action: 'edit', helpers: 0 })) }); v.advance(1);
    const ui = () => Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--office-ui')) * 2), at = () => +(localStorage.getItem('office.zoomN') || 3);
    const key = (k, o) => { const e = new KeyboardEvent('keydown', Object.assign({ key: k, cancelable: true }, o)); window.dispatchEvent(e); return e.defaultPrevented; };
    const r = { start: [at(), ui()], lang: OfficeView.hud().langBtn, theme: OfficeView.theme() }, walls = v.peek().scene.w;
    r.out = [key('-', { metaKey: true }), key('-', { ctrlKey: true }), key('-', { metaKey: true }), key('-', { metaKey: true })]; r.whole = [at(), ui()];
    r.steps = []; for (let i = 0; i < 16; i++) { key('=', { metaKey: true }); r.steps.push(ui()); }
    r.walls = v.peek().scene.w === walls;
    r.zero = [key('0', { metaKey: true }), at(), ui()];
    key('l', { metaKey: true }); key('t', { ctrlKey: true }); r.same = r.lang === OfficeView.hud().langBtn && r.theme === OfficeView.theme();
    key('[', { altKey: true, ctrlKey: true }); r.typed = [ui()]; key(']', { altKey: true }); r.typed.push(ui()); key('[', { metaKey: true }); r.typed.push(ui());
    A.cozy = was; localStorage.removeItem('office.zoomN'); localStorage.removeItem('office.ui');
    return r;`);
  check('zoom: Cmd and Ctrl with - go out to the whole office with smaller words, and the browser does not zoom', [one.start, one.out, one.whole], [[3, 24], [true, true, true, true], [0, 16]]);
  check('zoom: closer, the words only grow, up to half as big again; the walls stay', [one.steps.every((x, i) => !i || x >= one.steps[i - 1]), one.steps[one.steps.length - 1], one.walls], [true, 40, true]);
  check('zoom: Cmd+0 is the default step again and still the browser\'s own', one.zero, [false, 3, 24]);
  check('zoom: Cmd+L and Ctrl+T stay the browser\'s', one.same, true);
  check('bar: [ and ] size the words on keyboards that type them with Alt or AltGr too; Cmd+[ stays the browser\'s', one.typed, [16, 24, 24]);
  // A- and A+ stay in the bar in every language and at every size they set, on one line
  await metrics(1920, 1080, 1); await load('?bar');
  const bars = await run(`
    localStorage.removeItem('office.ui'); localStorage.removeItem('office.zoomN');
    const f = document.createElement('iframe'); f.style.cssText = 'width:1920px;height:1080px;border:0'; f.src = '/index.html?demo&still&lang=en'; document.body.appendChild(f);
    await new Promise((res) => { f.onload = res; }); await new Promise((res) => setTimeout(res, 1500));
    const W = f.contentWindow, D = f.contentDocument, hud = D.getElementById('hud'), r = { bad: [], font: [] }, wait = (ms) => new Promise((res) => setTimeout(res, ms));
    const ab = () => [...D.querySelectorAll('#ctl button[data-k=ui]')], ok = (at) => { const px = W.__fitHud();
      if (ab().length !== 2 || !ab().every((x) => x.getClientRects().length) || [...hud.children].reduce((w, c) => w + c.getBoundingClientRect().width, 0) > hud.clientWidth) r.bad.push(at); return px; };
    for (const c of ['ru', 'en', 'es', 'de', 'fr', 'pt-BR', 'zh-CN', 'ja']) { W.OfficeView.setLang(c, false); await wait(60); r.font.push(ok(c)); }
    for (const c of ['de', 'pt-BR']) { W.OfficeView.setLang(c, false); await wait(60); const px = ok(c);
      for (let i = 0; i < 5; i++) { ab()[1].click(); await wait(60); ok(c + ' A+' + i); }
      for (let i = 0; i < 7; i++) { ab()[0].click(); await wait(60); ok(c + ' A-' + i); }
      ab()[1].click(); ab()[1].click(); await wait(60); if (ok(c + ' back') !== px) r.bad.push(c + ' size back'); }
    r.pack = !!(W.OFFICE_ASSETS.furniture || {}).UI_B_PLUS; W.OfficeView.setLang('en', false); localStorage.removeItem('office.ui'); f.remove();
    return r;`);
  check('bar: A- and A+ stay on its one line at 1080p in all eight languages, pressed to both limits and back', bars.bad, []);
  // the pack's bar is 16 px at 1080p; the built-in look's starts at 2.5 % of the window's height and goes down by tenths, to 15 px here in most languages
  check('bar: its words keep their default size at 1080p in every language (16 px with the pack, 15 or more without)', bars.font.filter((px) => (bars.pack ? px !== 16 : px < 15)), []);
  console.log(failed ? failed + ' failed' : 'all passed');
} finally {
  try { ws && ws.close(); } catch { /* closed */ }
  proc.kill('SIGKILL'); server.close();
  try { rmSync(prof, { recursive: true, force: true }); } catch { /* chrome may hold it a moment */ }
}
process.exit(failed ? 1 : 0);
