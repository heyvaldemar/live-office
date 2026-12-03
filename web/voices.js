/* Live Office voices: each session reads its short phrase aloud with a voice of its own.
 * First choice: the neural voices of the speech server next to the office (tts/server.py: one Silero voice, baya, for
 * Russian, the others only when it cannot speak; Kokoro for English), asked through the office service
 * (POST /api/tts, then /api/tts/<clip>.wav), so the text stays on the home network. A session keeps its voice, pace and
 * tone by its id. When there is no speech server, it fails, its clip is not ready in 8 seconds or will not play, the
 * line goes to the browser's own speech: only voices that run on the device itself (localService), without the joke
 * voices of macOS (Bells, Zarvox, Whisper and the like), again the same voice, pitch and pace by the id. A speech
 * server that is down or fails is left alone for a minute. One that is only late is not: the office still makes the
 * clip and keeps it, so the phrase is quick the next time (an English one takes about 6 s on the home server, a Russian
 * one 0.5 s with Piper, about 0.2 s with Silero on the Mac); only three late answers in a row rest that language for a
 * minute, never the other one.
 * The dialog gives the voice's language (Russian on a Russian screen); else it is the text's (mostly Cyrillic: Russian; mostly Latin: English); with no
 * voice of that language it stays silent. It reads the dialog's short phrase, never the map's line. Browsers speak only after a tap or a key.
 * The volume is its own (his «может надо сделать возможность менять громкость для голосов?», 3 December): office.voiceVol in
 * the browser, moved by louder() and quieter(); until it is first moved it is the music's, so nothing changes by itself. The
 * waiting bell rings at it too. The on/off is its own (V), kept in the browser; at night a little softer.
 * Before each line the session's own two soft notes (OfficeMusic.blip), so the ear knows who speaks before the name.
 * Gentle by his ask (2026-11-29): female voices first, wherever there are any (the speech server's by their `sex`, the
 * device's by name), an unhurried pace, a tone kept close to the voice's own, and the neural clip a little warmer with a
 * small room (OfficeMusic.voiceIn) while the sound is awake.
 *   window.OfficeVoices: toggle(), state(), onChange(fn), say(id, text, lang), langOf(text), and for tests pick(id, lang),
 *   pickNeural(id, lang), refreshNeural(), ruSpeech(text), useVoices(list), useWait(ms) */
(function () {
  'use strict';
  const S = window.speechSynthesis;
  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } return null; };
  const JOKES = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Pipe Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Deranged|Hysterical|Junior|Ralph|Kathy|Fred|Princess)\b/i;
  const ROBOTS = /^(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/i;  // the old robotic voices: only when fewer than three good ones
  // the device's female voices by name (Web Speech has no field for it): macOS, Windows, Chrome's own, and any "Female"
  const FEMALE = /^(Milena|Katya|Alena|Irina|Svetlana|Dariya|Anna|Elena|Tatiana|Samantha|Karen|Moira|Tessa|Fiona|Victoria|Allison|Ava|Susan|Serena|Zoe|Nicky|Kate|Martha|Catherine|Noelle|Zira|Hazel|Linda|Heera|Eva|Jenny|Aria|Emma|Sonia|Libby|Google русский|Google US English)\b|female|женск/i;
  // pace 0.9-1: Piper stretches exactly, Silero by SSML per cent (90% comes out about 0.93 of its own pace, 2026-12-01)
  // voices he picked by ear, as he heard them (samples of 2026-12-01): baya at pace 1 and tone 1.03 first, kseniya at pace 1
  // and tone 1.0 second; since 2 December baya alone («пусть baya звучит всегда»), kseniya her fallback. Every session in one of them keeps the voice's own pace (Silero's 95% via SSML
  // was the "strange" one) and a tone within 0.01 of what he heard: the usual 0.95-1.03 spread, squeezed to a quarter
  const HEARD = { 'ru-baya': { tone: 1.03, slowest: 1 }, 'ru-kseniya': { tone: 1.0, slowest: 1 } };
  const SPEEDS = [0.9, 0.95, 1], NEURAL_MAX = 160, WAIT_MS = 8000, REST_MS = 60000, BLIP_MS = 300, SLOW_ROW = 3;   // unhurried: never faster than the voice's own
  // a Russian neural voice reads Latin letters badly: names of tools and projects get their Russian sound for it
  // (the dialog keeps the spelling); a word not listed is read by simple letter rules, an acronym letter by letter
  const LEX = { github: 'гитхаб', gitlab: 'гитлаб', kyverno: 'киверно', oxy: 'окси', docker: 'докер', kubernetes: 'кубернетис', k8s: 'кубернетис', cypress: 'сайпресс',
    upstream: 'апстрим', office: 'офис', portfolio: 'портфолио', verdict: 'вердикт', youtube: 'ютуб', vault: 'волт', coder: 'кодер', live: 'лайв', mac: 'мак',
    linkedin: 'линкедин', oscal: 'оскал', fleet: 'флит', triage: 'триаж', redis: 'редис', gvisor: 'джи-вайзор', aperture: 'эпертур', compose: 'компоуз',
    agent: 'эйджент', agents: 'эйдженты', sandbox: 'сэндбокс', security: 'секьюрити', benchmark: 'бенчмарк', cloud: 'клауд', evidence: 'эвиденс', pack: 'пак',
    map: 'мап', hub: 'хаб', step: 'стэп', steps: 'стэпс', look: 'лук', replies: 'риплайс', issues: 'ишьюс', issue: 'ишью', user: 'юзер', data: 'дата',
    boundary: 'баундари', game: 'гейм', games: 'геймс', line: 'лайн', site: 'сайт', post: 'пост', readme: 'ридми', main: 'мейн', push: 'пуш', netlify: 'нетлифай',
    claude: 'клод', terraform: 'терраформ', helm: 'хелм', release: 'релиз', template: 'темплейт', templates: 'темплейты', workflow: 'воркфлоу', ok: 'окей',
    e2e: 'и-ту-и', the: 'зе', and: 'энд', of: 'оф', for: 'фор', to: 'ту', run: 'ран', tests: 'тесты', test: 'тест', pipeline: 'пайплайн', studio: 'студио', radar: 'радар' };
  const LETTER = { a: 'эй', b: 'би', c: 'си', d: 'ди', e: 'и', f: 'эф', g: 'джи', h: 'эйч', i: 'ай', j: 'джей', k: 'кей', l: 'эл', m: 'эм', n: 'эн', o: 'оу',
    p: 'пи', q: 'кью', r: 'ар', s: 'эс', t: 'ти', u: 'ю', v: 'ви', w: 'дабл-ю', x: 'экс', y: 'уай', z: 'зед' };
  const DIG = [['sch', 'ш'], ['sh', 'ш'], ['ch', 'ч'], ['th', 'т'], ['ph', 'ф'], ['ck', 'к'], ['qu', 'кв'], ['oo', 'у'], ['ee', 'и'], ['ea', 'и'], ['ou', 'ау'],
    ['ai', 'эй'], ['ay', 'эй'], ['oa', 'оу'], ['kh', 'х'], ['zh', 'ж'], ['ts', 'ц'], ['ya', 'я'], ['yu', 'ю'], ['yo', 'ё']];
  const ONE = { a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', j: 'дж', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п', q: 'к', r: 'р',
    s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс', y: 'и', z: 'з' };
  function ruWord(word) {
    const w = word.toLowerCase();
    if (LEX[w]) return LEX[w];
    if (/^[A-Z]{2,5}$/.test(word)) return w.split('').map((c) => LETTER[c]).join('-');                  // AWS, PR, GKE
    let out = '';
    for (let i = 0; i < w.length;) {
      const d = DIG.find(([k]) => w.startsWith(k, i));
      if (d) { out += d[1]; i += d[0].length; continue; }
      const c = w[i], nx = w[i + 1] || '';
      out += c === 'c' && /[eiy]/.test(nx) ? 'с' : c === 'e' && i === 0 ? 'э' : c === 'e' && i === w.length - 1 && i > 1 ? '' : ONE[c] || c;
      i += 1;
    }
    return out;
  }
  function ruSpeech(text) { return String(text).replace(/[A-Za-z][A-Za-z0-9']*/g, ruWord).replace(/#(?=[0-9])/g, 'номер '); }
  let on = store('office.voice') !== 'off', armed = false, given = null;
  let neural = [], restUntil = 0, turn = 0, playing = null, wait = WAIT_MS;  // the speech server's voices; the line being said
  const late = {}, langRest = {};                                            // a language's late answers in a row, and its own rest
  const hooks = [];
  const tell = () => hooks.forEach((f) => { try { f(api.state()); } catch (e) { /* never stops the page */ } });
  const VKEY = 'office.voiceVol';
  function vol() {                                                            // 0-1 in tenths, as the music's; the music's until first moved
    const s = store(VKEY);
    if (s != null && s !== '' && isFinite(+s)) return Math.max(0, Math.min(1, +s));
    return window.OfficeMusic ? Math.sqrt(OfficeMusic.level()) : 0.5;
  }
  function setVol(v) { store(VKEY, String(Math.round(Math.max(0, Math.min(1, v)) * 10) / 10)); tell(); }
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };

  function all() { return given || (S ? S.getVoices() : []); }
  function pool(lang) {                                                       // the device's own voices of one language, steady order
    const want = (lang || 'en').slice(0, 2).toLowerCase();
    const mine = all().filter((v) => v.localService && (v.lang || '').slice(0, 2).toLowerCase() === want && !JOKES.test(v.name))
      .sort((a, b) => (a.name + a.lang).localeCompare(b.name + b.lang));
    const good = mine.filter((v) => !ROBOTS.test(v.name)), soft = good.filter((v) => FEMALE.test(v.name));
    return soft.length ? soft : good.length >= 3 ? good : mine;               // female first, then any good one
  }
  function pick(id, lang) {                                                   // the same voice, pitch and pace for a session every time
    const p = pool(lang);
    if (!p.length) return null;
    const h = hash(String(id));
    return { voice: p[h % p.length], pitch: 0.94 + ((h >>> 8) % 13) / 100, rate: 0.88 + ((h >>> 16) % 11) / 100 };   // pitch 0.94-1.06, rate 0.88-0.98
  }
  function neuralPool(lang) {                                                 // the speech server's voices of a language, female first
    const p = neural.filter((v) => v.lang === lang).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), soft = p.filter((v) => v.sex === 'f');
    return soft.length ? soft : p;
  }
  function pickNeural(id, lang) {                                             // a neural voice of its own, its pace, and a tone a little up or down
    if (Date.now() < restUntil || Date.now() < (langRest[lang] || 0)) return null;
    const p = neuralPool(lang);
    if (!p.length) return null;
    const h = hash('neural|' + id), voice = p[h % p.length].id;
    const speed = SPEEDS[(h >>> 8) % SPEEDS.length], tone = 0.95 + ((h >>> 16) % 9) / 100;   // tone 0.95-1.03: a voice stays itself, a little lower is warmer
    const near = HEARD[voice];
    if (near) return { voice, lang, speed: Math.max(near.slowest, speed), tone: +(near.tone + (tone - 0.99) / 4).toFixed(4) };
    return { voice, lang, speed, tone };
  }
  function refreshNeural() {                                                  // which neural voices the office has now; none on a page opened as a file
    if (!window.fetch || !/^https?:$/.test(location.protocol)) return Promise.resolve(neural);
    return fetch('/api/tts/voices', { cache: 'no-store', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : { voices: [] }))
      .catch(() => ({ voices: [] }))
      .then((d) => {
        const was = neural.length;
        neural = (d && Array.isArray(d.voices) ? d.voices : []).filter((v) => v && typeof v.id === 'string' && (v.lang === 'ru' || v.lang === 'en'));
        if (neural.length !== was) tell();
        return neural;
      });
  }
  function langOf(text) {                                                    // by the text itself, never the page: most letters Cyrillic, Russian
    const cyr = (String(text).match(/[Ѐ-ӿ]/g) || []).length, lat = (String(text).match(/[a-z]/gi) || []).length;
    if (cyr >= 3 || (cyr && cyr >= lat)) return 'ru';                       // a Russian word makes it Russian; Latin names are read for it
    if (lat) return 'en';
    return window.OfficeView && OfficeView.lang ? OfficeView.lang() : 'en';
  }
  function night() { return window.OfficeMusic && OfficeMusic.night ? OfficeMusic.night() : false; }
  function hush() {                                                           // the dialog moved on: the last line stops
    turn += 1;
    if (S) S.cancel();
    if (playing) { try { playing.pause(); } catch (e) { /* gone already */ } playing = null; }
  }
  function speak(v, text, level) {                                            // the device's own speech
    const u = new SpeechSynthesisUtterance(text.slice(0, 400));
    u.voice = v.voice; u.lang = v.voice.lang; u.pitch = v.pitch; u.rate = v.rate; u.volume = level;
    S.speak(u);
  }
  function sayNeural(mine, n, text, level, v, said) {                       // text: what the speech server reads; said: the device's version
    const ctl = window.AbortController ? new AbortController() : null;
    let tooLate = false;
    const timer = setTimeout(() => { tooLate = true; if (ctl) ctl.abort(); }, wait);
    const t0 = Date.now();
    const instead = () => { if (mine === turn && v && S) speak(v, said, level); };   // the device's voice, if this line is still the current one
    fetch('/api/tts', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voice: n.voice, speed: n.speed, text }), signal: ctl ? ctl.signal : undefined })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => {
        clearTimeout(timer);
        late[n.lang] = 0;                                                     // it answered in time
        if (mine !== turn) return;
        if (!d || !/^[0-9a-f]{24}$/.test(d.clip || '')) throw new Error('no clip');
        const a = new Audio('/api/tts/' + d.clip + '.wav');
        a.preservesPitch = false; a.webkitPreservesPitch = false; a.mozPreservesPitch = false;   // the tone moves with the rate
        a.defaultPlaybackRate = n.tone; a.playbackRate = n.tone; a.volume = level;
        warm(a, level);
        playing = a;
        setTimeout(() => {                                                    // after the session's two notes
          if (mine !== turn) return;
          const p = a.play();
          if (p && p.catch) p.catch(() => { if (playing === a) playing = null; instead(); });
        }, Math.max(0, t0 + BLIP_MS - Date.now()));
      })
      .catch((e) => {
        clearTimeout(timer);
        if (tooLate) {                                                        // late, not down: the office still makes the clip and keeps it
          late[n.lang] = (late[n.lang] || 0) + 1;
          if (late[n.lang] >= SLOW_ROW) { late[n.lang] = 0; langRest[n.lang] = Date.now() + REST_MS; }   // late line after line: this language rests
        } else if (e === 404) refreshNeural();                                // its list changed
        else if (e !== 429) restUntil = Date.now() + REST_MS;                 // down or broken: the device's voices for a minute
        instead();
      });
  }
  function warm(a, level) {                                                   // the clip through the music's warm voice chain, when the sound is awake
    const into = window.OfficeMusic && OfficeMusic.voiceIn ? OfficeMusic.voiceIn() : null;
    if (!into) return false;
    try {
      const ac = into.context, src = ac.createMediaElementSource(a), g = ac.createGain();
      g.gain.value = level; a.volume = 1;                                     // the level moves to the chain
      src.connect(g); g.connect(into);
      const off = () => { try { src.disconnect(); g.disconnect(); } catch (e) { /* gone already */ } };
      a.addEventListener('ended', off, { once: true }); a.addEventListener('pause', off, { once: true });
      return true;
    } catch (e) { a.volume = level; return false; }                           // as before: straight out
  }
  function say(id, text, lang) {                                              // neural | spoken | off | asleep | novoice | quiet
    if (!on) return 'off';
    if (!text) return 'novoice';
    const line = String(text).replace(/\s+/g, ' ').trim();
    lang = lang === 'ru' || lang === 'en' ? lang : langOf(line);             // the phrase's language, given by the dialog, else by the letters
    const heard = lang === 'ru' ? ruSpeech(line) : line;
    const n = heard.length <= NEURAL_MAX ? pickNeural(id, lang) : null, v = S ? pick(id, lang) : null;
    if (!n && !v) return 'novoice';
    if (!armed) return 'asleep';
    const v0 = vol();                                                         // the voices' own volume, as the ear hears it
    if (v0 <= 0) return 'quiet';
    const level = Math.min(1, v0 * (night() ? 0.7 : 1));
    hush();
    if (window.OfficeMusic && OfficeMusic.blip) OfficeMusic.blip(id, level);   // its own two soft notes first: who speaks, by ear
    if (n) { sayNeural(turn, n, heard, level, v, line); return 'neural'; }
    const mine = turn;
    setTimeout(() => { if (mine === turn) speak(v, line, level); }, BLIP_MS);
    return 'spoken';
  }
  const api = {
    toggle() { on = !on; store('office.voice', on ? 'on' : 'off'); if (!on) hush(); tell(); },
    louder() { setVol(vol() + 0.1); },
    quieter() { setVol(vol() - 0.1); },
    level() { const v = vol(); return v * v; },                               // as the music's level(): the square, for the bell
    own: () => { const s = store(VKEY); return s != null && s !== ''; },     // tests: moved by hand yet
    state() {
      const l = window.OfficeView && OfficeView.lang ? OfficeView.lang() : 'en';
      return { on, armed, vol: vol(), voices: pool(l).length + neuralPool(l).length, ru: pool('ru').length + neuralPool('ru').length, neural: neural.length };
    },
    onChange(f) { hooks.push(f); },
    say, pick, pickNeural, langOf, refreshNeural, ruSpeech,
    useVoices(list) { given = list; },                                        // tests: a made-up list of device voices
    useWait(ms) { wait = ms > 0 ? ms : WAIT_MS; },                            // tests: a shorter wait for the clip
  };
  window.OfficeVoices = api;
  const arm = () => { if (!armed) { armed = true; tell(); } };                // speech, like sound, waits for the first tap or key
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => addEventListener(ev, arm, { passive: true }));
  if (S && 'onvoiceschanged' in S) S.addEventListener('voiceschanged', tell);
  refreshNeural();
  setInterval(refreshNeural, 300000);                                         // the speech server may come and go
})();
