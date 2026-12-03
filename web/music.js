/* Live Office music: a shuffled playlist of real lo-fi tracks (music/list.json, the files next to it; licensed per THIRD_PARTY.md,
 * never in git), each fading into the next. Browsers start sound only after a tap or a key, so a music turned on earlier waits
 * for the first one. The choice and the volume are kept in the browser.
 * chime(id) rings softly when a session starts waiting for him: two warm bell notes at the voices' level, the same on/off (M),
 * softer at night; once in 30 s per session and once in 10 s for the whole office.
 * blip(id) plays a session's own two soft notes (a pentatonic pair and a gap of its own) before its voice speaks.
 * Christmas tracks (xmas-*.mp3) play only from 1 December to 7 January, every other track then (OfficeView.xmas forces it).
 * voiceIn() is the input of the voices' warm chain (a low shelf up, the highs down, a small room), on the bell's engine.
 *   window.OfficeMusic: toggle(), louder(), quieter(), state(), onChange(fn), level(), chime(id), blip(id, level), voiceIn(), renderChime() for tests */
(function () {
  'use strict';
  const FADE_S = 4;                                                           // one track fades into the next over four seconds
  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } return null; };
  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

  let on = store('office.music') !== 'off', playing = false;                 // on unless he turned it off
  let vol = Math.max(0, Math.min(1, +(store('office.vol') || 0.5)));
  const hooks = [];
  const tell = () => hooks.forEach((f) => { try { f(api.state()); } catch (e) { /* a broken listener does not stop the music */ } });
  function level() { return vol * vol; }                                     // the ear hears volume by its square

  // the playlist: two players, so one can fade out while the next fades in
  let list = null, order = [], at = -1, cur = null, next = null, fadeT = 0, tick = 0;
  const pl = [new Audio(), new Audio()];
  pl.forEach((a) => { a.preload = 'auto'; a.volume = 0; });
  function loadList() {
    if (list) return Promise.resolve(list);
    return fetch('music/list.json', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : []), () => [])
      .then((j) => { list = (Array.isArray(j) ? j : []).filter((n) => /^[a-z0-9-]{1,60}\.mp3$/.test(n)); return list; }, () => (list = []));
  }
  function season() { const x = window.OfficeView && window.OfficeView.xmas; if (x != null) return !!x; const d = new Date(), m = d.getMonth(); return m === 11 || (m === 0 && d.getDate() <= 7); }
  function playlist(l, xm) {                                                  // xmas-*.mp3 only in the season (1 December to 7 January)
    const carols = l.filter((n) => n.startsWith('xmas-')), rest = l.filter((n) => !n.startsWith('xmas-'));
    return xm || !rest.length ? rest.concat(carols) : rest;                // never an empty list
  }
  function mixIn(a, b) {                                                     // in the season: a carol, then another track, as long as both last
    const out = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) { if (i < b.length) out.push(b[i]); if (i < a.length) out.push(a[i]); }
    return out;
  }
  function shuffle() {                                                        // every track once, in a new order, never the last one first
    const last = order[at], xm = season(), pool = playlist(list, xm);
    const mixed = (arr) => { arr = arr.slice(); for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = arr[i]; arr[i] = arr[j]; arr[j] = t; } return arr; };
    order = xm ? mixIn(mixed(pool.filter((n) => !n.startsWith('xmas-'))), mixed(pool.filter((n) => n.startsWith('xmas-')))) : mixed(pool);
    if (order.length > 1 && order[0] === last) order.push(order.shift());
    at = -1;
  }
  function nextName() { if (at + 1 >= order.length) shuffle(); return order[++at]; }
  function begin(a) { a.src = 'music/' + nextName(); a.volume = 0; return a.play(); }
  function mix() {                                                            // the volumes, every 100 ms: fades and the level
    const L = level();
    if (next) {
      fadeT = Math.min(1, fadeT + 0.1 / FADE_S);
      next.volume = L * fadeT; if (cur) cur.volume = L * (1 - fadeT);
      if (fadeT >= 1) { if (cur) { cur.pause(); cur.removeAttribute('src'); cur.load(); } cur = next; next = null; }
    } else if (cur && playing) {
      cur.volume = Math.min(L, (cur.volume || 0) + L * 0.05);                 // the first track fades in too, and a new level glides
      if (cur.volume > L) cur.volume = L;
      if (cur.duration && cur.duration - cur.currentTime < FADE_S) {        // near the end: the next one comes in
        next = pl[0] === cur ? pl[1] : pl[0]; fadeT = 0;
        begin(next).catch(() => { next = null; });
      }
    }
  }
  function start() {
    wakeBell();
    loadList().then((l) => {
      if (!on || !l.length) { playing = false; tell(); return; }
      if (!cur) { cur = pl[0]; shuffle(); }
      const go = cur.getAttribute('src') ? cur.play() : begin(cur);
      go.then(() => { playing = true; if (!tick) tick = setInterval(mix, 100); tell(); },
        () => { playing = false; tell(); });                                  // no tap yet: it starts on the first one
    });
  }
  function stop() {
    playing = false;
    const L = level(), a = cur, b = next;
    let k = 1;
    const fade = setInterval(() => {                                          // a short fade out, then a pause where it was
      k -= 0.1; [a, b].forEach((x) => { if (x) x.volume = Math.max(0, L * k); });
      if (k <= 0) {
        clearInterval(fade);
        if (!on) { [a, b].forEach((x) => x && x.pause()); clearInterval(tick); tick = 0; if (b) { cur = b; next = null; } }
      }
    }, 60);
    tell();
  }
  function setVol(v) { vol = Math.round(Math.max(0, Math.min(1, v)) * 10) / 10; store('office.vol', String(vol)); tell(); }

  // the bell: a small engine of its own, a warm sine with a fading partial, a soft room, a limiter
  let bellAc = null;
  function Bell(ac) {
    const E = { ac };
    E.master = ac.createGain(); E.master.gain.value = 1;
    E.warm = ac.createBiquadFilter(); E.warm.type = 'lowpass'; E.warm.frequency.value = 2600; E.warm.Q.value = 0.5;
    const room = ac.createConvolver(), n = Math.round(ac.sampleRate * 1.8), ir = ac.createBuffer(2, n, ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3.5); }
    room.buffer = ir; const wet = ac.createGain(); wet.gain.value = 0.22;
    E.limit = ac.createDynamicsCompressor(); E.limit.threshold.value = -3; E.limit.knee.value = 0; E.limit.ratio.value = 20; E.limit.attack.value = 0.002; E.limit.release.value = 0.12;
    E.warm.connect(E.master); E.warm.connect(room); room.connect(wet); wet.connect(E.master); E.master.connect(E.limit); E.limit.connect(ac.destination);
    return E;
  }
  function voiceChain(E) {                                                     // the neural voices' warmth: fuller lows, softer highs, a small room
    const ac = E.ac;
    const low = ac.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 220; low.gain.value = 2.5;
    const high = ac.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 3800; high.gain.value = -6;
    const top = ac.createBiquadFilter(); top.type = 'lowpass'; top.frequency.value = 7500; top.Q.value = 0.5;
    const room = ac.createConvolver(), n = Math.round(ac.sampleRate * 0.9), ir = ac.createBuffer(2, n, ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 4); }
    room.buffer = ir; const wet = ac.createGain(); wet.gain.value = 0.1;
    low.connect(high); high.connect(top); top.connect(E.limit); top.connect(room); room.connect(wet); wet.connect(E.limit);
    return low;
  }
  function bell(E, m, t, peak) {
    const ac = E.ac, f = hz(m), o = ac.createOscillator(), mod = ac.createOscillator(), mg = ac.createGain(), g = ac.createGain();
    o.type = 'sine'; o.frequency.value = f; mod.type = 'sine'; mod.frequency.value = f * 3;
    mg.gain.setValueAtTime(f * 0.9, t); mg.gain.exponentialRampToValueAtTime(f * 0.02, t + 0.9);
    mod.connect(mg); mg.connect(o.frequency);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + 0.012); g.gain.exponentialRampToValueAtTime(peak * 0.3, t + 0.7); g.gain.exponentialRampToValueAtTime(0.0005, t + 3);
    o.connect(g); g.connect(E.warm); o.start(t); mod.start(t); o.stop(t + 3.1); mod.stop(t + 3.1);
  }
  function ring(E, t, soft) {                                                 // E5 and the B above: a fifth, gentle over any track
    const peak = soft ? 0.07 : 0.14;
    bell(E, 76, t, peak); bell(E, 83, t + 0.24, peak * 0.85);
  }
  function wakeBell() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!bellAc) bellAc = Bell(new AC());
    if (bellAc.ac.state !== 'running') bellAc.ac.resume().catch(() => {});
  }
  function night() {
    const h = window.OfficeView && window.OfficeView.hour != null ? window.OfficeView.hour : new Date().getHours() + new Date().getMinutes() / 60;
    return h >= 21 || h < 7;
  }
  const BLIP_SCALE = [72, 74, 76, 79, 81, 84, 86, 88];                      // C major pentatonic, two octaves: any two notes sit well together
  const hashId = (s) => { let h = 2166136261; s = String(s); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  function blipNotes(id) { const h = hashId('blip|' + id); return [BLIP_SCALE[h % 8], BLIP_SCALE[(h >>> 4) % 8], 0.09 + ((h >>> 8) % 4) * 0.02]; }
  const bellGain = () => (window.OfficeVoices && OfficeVoices.level ? OfficeVoices.level() : level()) * 1.4;   // an alert: at the voices' level, not the music's
  const CHIME_SESSION_MS = 30000, CHIME_OFFICE_MS = 10000, rung = new Map();
  let rungAny = -1e15;

  const api = {
    toggle() { on = !on; store('office.music', on ? 'on' : 'off'); if (on) start(); else stop(); },
    louder() { setVol(vol + 0.1); if (on && !playing) start(); },
    quieter() { setVol(vol - 0.1); },
    state() { return { on, playing, vol, tracks: list ? list.length : null }; },
    onChange(f) { hooks.push(f); },
    level,
    night,
    bellGain,                                                                 // tests
    chime(id, now) {                                                          // played | asleep (no tap yet) | off (M) | again | busy
      now = now == null ? Date.now() : now;
      if (!on) return 'off';
      if (now - (rung.has(id) ? rung.get(id) : -1e15) < CHIME_SESSION_MS) return 'again';
      if (now - rungAny < CHIME_OFFICE_MS) return 'busy';
      rung.set(id, now); rungAny = now;
      if (rung.size > 500) rung.clear();
      if (!bellAc || bellAc.ac.state !== 'running') return 'asleep';
      bellAc.master.gain.value = bellGain();
      ring(bellAc, bellAc.ac.currentTime + 0.05, night());
      return 'played';
    },
    blip(id, lvl) {                                                           // a session's own two soft notes before it speaks: played | asleep
      if (!bellAc || bellAc.ac.state !== 'running') return 'asleep';
      const E = bellAc, ac = E.ac, [a, b, gap] = blipNotes(id), t = ac.currentTime + 0.02, peak = night() ? 0.05 : 0.08;
      const g0 = ac.createGain(); g0.gain.value = Math.max(0, Math.min(1, lvl == null ? Math.sqrt(level()) : lvl)) * 1.4; g0.connect(E.warm);
      [a, b].forEach((m, i) => {
        const o = ac.createOscillator(), g = ac.createGain(), t1 = t + i * gap;
        o.type = 'triangle'; o.frequency.value = hz(m);
        g.gain.setValueAtTime(0, t1); g.gain.linearRampToValueAtTime(peak, t1 + 0.008); g.gain.exponentialRampToValueAtTime(0.0005, t1 + 0.16);
        o.connect(g); g.connect(g0); o.start(t1); o.stop(t1 + 0.18);
      });
      return 'played';
    },
    blipNotes,
    playlist,                                                                 // tests: which tracks play, in the season or out of it
    mixIn,
    voiceIn() {                                                               // where a neural clip goes to sound warm; null while the sound sleeps
      if (!bellAc || bellAc.ac.state !== 'running') return null;
      if (!bellAc.voice) bellAc.voice = voiceChain(bellAc);
      return bellAc.voice;
    },
    renderChime(soft) {                                                       // tests: the bell alone, offline, at full volume
      const sr = 22050, ac = new OfflineAudioContext(1, sr * 4, sr), E = Bell(ac);
      ring(E, 0.05, !!soft);
      return ac.startRendering().then((buf) => { const d = buf.getChannelData(0); let peak = 0, sum = 0; for (let i = 0; i < d.length; i++) { peak = Math.max(peak, Math.abs(d[i])); sum += d[i] * d[i]; } return { peak, rms: Math.sqrt(sum / d.length) }; });
    },
  };
  window.OfficeMusic = api;
  // a music turned on earlier waits for the first tap or key (browsers ask for a gesture before sound)
  const wake = () => { wakeBell(); if (on && !playing) start(); };
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => addEventListener(ev, wake, { passive: true }));
  if (on) start();
})();
