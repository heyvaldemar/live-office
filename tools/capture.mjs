// Screenshots, GIF frames and a frame-rate reading of an office page in headless Chrome, over the DevTools protocol.
// No packages: Node 22+ (fetch, WebSocket) and the installed Chrome.
//   node tools/capture.mjs --url 'http://127.0.0.1:18082/mock.html?demo&hour=13' --out DIR [--name day] [--w 1920 --h 1080]
//        [--wait 2500] [--frames 40 --every 120]      (frames: f0000.png… for ffmpeg)
// Prints the renderer's own stats (fps, frame time in ms) after the capture.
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
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send('Page.enable');
  await send('Page.navigate', { url: args.url });
  await sleep(+(args.wait || 2500));
  mkdirSync(args.out, { recursive: true });
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(args.out, name), Buffer.from(r.result.data, 'base64')); };
  const n = +(args.frames || 0);
  if (!n) await shot((args.name || 'shot') + '.png');
  else for (let i = 0; i < n; i++) {
    const t0 = Date.now();
    await shot('f' + String(i).padStart(4, '0') + '.png');
    const left = +(args.every || 120) - (Date.now() - t0);
    if (left > 0) await sleep(left);
  }
  const st = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__office && window.__office.stats)', returnByValue: true });
  console.log('stats', st.result.result.value);
} finally {
  try { ws && ws.close(); } catch { /* closing anyway */ }
  proc.kill();
  await sleep(300);
  rmSync(prof, { recursive: true, force: true });
}
