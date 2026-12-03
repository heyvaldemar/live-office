// Screenshots, GIF frames and a frame-rate reading of an office page in headless Chrome, over the DevTools protocol.
// No packages: Node 22+ (fetch, WebSocket) and the installed Chrome.
//   node tools/capture.mjs --url 'http://127.0.0.1:18082/mock.html?demo&hour=13' --out DIR [--name day] [--w 1920 --h 1080]
//        [--wait 2500] [--frames 40 --every 120]      (frames: f0000.png… for ffmpeg)
//        [--dpr 3 --mobile 1]   a phone or a tablet: its pixel ratio, a mobile viewport and touch
//        [--fps 20]   the page runs on a stepped clock instead: every frame is exactly 1/fps of the page's time apart,
//                     however long a screenshot takes; --wait is then the page's time before the first frame,
//                     the page's clock starts at one fixed instant and Math.random is seeded (--seed 1),
//                     so the same command gives the same frames
//        [--js EXPR]  run in the page before the first picture (open a menu, press a key)
// Prints the renderer's own stats (fps, frame time in ms) after the capture, and with --eval EXPR that expression's value.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = {};
process.argv.slice(2).forEach((v, i, a) => { if (v.startsWith('--')) args[v.slice(2)] = a[i + 1]; });
const W = +(args.w || 1920), H = +(args.h || 1080), port = 9300 + Math.floor(Math.random() * 500);
const chrome = args.chrome || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const prof = mkdtempSync(join(tmpdir(), 'office-cap-'));
const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + prof, '--window-size=' + W + ',' + H,
  '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
try {
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    try { page = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find((t) => t.type === 'page'); } catch { await sleep(200); }
  }
  if (!page) throw new Error('Chrome did not start');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const dpr = +(args.dpr || 1), mobile = args.mobile === '1';           // --dpr 3 --mobile 1: a phone, pixels and touch as it has them
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: dpr, mobile });
  if (mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Page.enable');
  const fps = +(args.fps || 0);
  if (fps) await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + steppedClock.toString() + ')(' + (+(args.seed || 1) >>> 0) + ')' });
  await send('Page.navigate', { url: args.url });
  const step = async (ms) => {                                             // the page's time moves only here, in 60 Hz ticks
    for (let left = ms; left > 0.001;) { const d = Math.min(left, 1000 / 60); await send('Runtime.evaluate', { expression: '__step(' + d + ')' }); left -= d; }
  };
  if (fps) { await sleep(1500); for (let t = 0; t < +(args.wait || 2500); t += 250) { await step(250); await sleep(5); } }   // loading is real, the story is stepped
  else await sleep(+(args.wait || 2500));
  if (args.js) { await send('Runtime.evaluate', { expression: args.js }); if (fps) await step(400); else await sleep(400); }   // --js EXPR: a click before the picture
  mkdirSync(args.out, { recursive: true });
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(args.out, name), Buffer.from(r.result.data, 'base64')); };
  const n = +(args.frames || 0);
  if (!n) await shot((args.name || 'shot') + '.png');
  else if (fps) for (let i = 0; i < n; i++) { await step(1000 / fps); await shot('f' + String(i).padStart(4, '0') + '.png'); }
  else for (let i = 0; i < n; i++) {
    const t0 = Date.now();
    await shot('f' + String(i).padStart(4, '0') + '.png');
    const left = +(args.every || 120) - (Date.now() - t0);
    if (left > 0) await sleep(left);
  }
  const st = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__office && window.__office.stats)', returnByValue: true });
  console.log('stats', st.result.result.value);
  if (args.eval) {                                                         // --eval EXPR: what the page says, for a layout check
    const ev = await send('Runtime.evaluate', { expression: 'JSON.stringify(' + args.eval + ')', returnByValue: true });
    console.log('eval', ev.result.result ? ev.result.result.value : JSON.stringify(ev.result));
  }
} finally {
  try { ws && ws.close(); } catch { /* closing anyway */ }
  proc.kill();
  await sleep(300);
  rmSync(prof, { recursive: true, force: true });
}

// Runs inside the page before its own scripts: Date, performance.now, timers and animation frames follow a clock
// that only __step(ms) moves, so a slow screenshot never makes a jerk in the picture.
function steppedClock(seed) {
  const RealDate = Date, base = RealDate.UTC(2026, 4, 20, 12), p0 = performance.now(), timers = new Map();   // the same instant every run
  let now = 0, seq = 1, frames = new Map(), r = seed;
  Math.random = () => {                                                    // mulberry32
    r = (r + 0x6D2B79F5) | 0; let t = Math.imul(r ^ (r >>> 15), 1 | r);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  window.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(base + now); } static now() { return base + now; } };
  performance.now = () => p0 + now;
  window.setTimeout = (f, ms, ...a) => { const id = seq++; timers.set(id, { at: now + Math.max(0, +ms || 0), f, a, n: id }); return id; };
  window.setInterval = (f, ms, ...a) => { const id = seq++, every = Math.max(1, +ms || 0); timers.set(id, { at: now + every, f, a, every, n: id }); return id; };
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestAnimationFrame = (f) => { const id = seq++; frames.set(id, f); return id; };
  window.cancelAnimationFrame = (id) => { frames.delete(id); };
  window.__step = (ms) => {
    const end = now + ms;
    for (;;) {                                                             // the timers that fall due, oldest first
      let id = null, t = null;
      timers.forEach((v, k) => { if (v.at <= end && (!t || v.at < t.at || (v.at === t.at && v.n < t.n))) { id = k; t = v; } });
      if (!t) break;
      now = Math.max(now, t.at);
      if (t.every) { t.at += t.every; t.n = seq++; } else timers.delete(id);
      try { if (typeof t.f === 'function') t.f(...t.a); } catch (e) { console.error(e); }
    }
    now = end;
    const due = frames; frames = new Map();
    due.forEach((f) => { try { f(p0 + now); } catch (e) { console.error(e); } });
  };
}
