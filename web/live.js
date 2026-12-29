/* TV page glue: the service stream -> the shared renderer. Add ?demo to the address to run on fake people. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const canvas = $('c');
  let view = null, model = null, lastMsg = 0, connected = false, build = null;
  // a page may make no sound before the first tap or key: which one to ask for (a phone has no keys, a TV's remote has nothing else)
  const tapWord = (H) => (navigator.maxTouchPoints > 0 && window.matchMedia && matchMedia('(pointer: coarse)').matches ? H.tapScreen : H.tapToPlay);
  const voiceHint = window.__voiceHint = () => { const H = OfficeView.hud(); return H.voices + ': ' + tapWord(H); };

  function counts(m) {
    let work = 0, wait = 0, idle = 0;
    m.people.forEach((p) => { if (p.state === 'wait') wait++; else if (p.state === 'work' || p.state === 'think' || p.state === 'tidy') work++; else if (p.state !== 'away') idle++; });
    $('c-work').firstChild.textContent = work; $('c-wait').firstChild.textContent = wait; $('c-idle').firstChild.textContent = idle;
    const H = OfficeView.hud(), pl = OfficeView.plural;                      // the words follow the count and the language
    $('c-work').lastChild.textContent = ' ' + pl(work, H.work); $('c-wait').lastChild.textContent = ' ' + pl(wait, H.wait); $('c-idle').lastChild.textContent = ' ' + pl(idle, H.idle);
  }
  function relabel() {
    const H = OfficeView.hud();
    document.title = H.title;
    const br = document.querySelector('.brand'); if (br) br.textContent = H.brand;
    if ($('msg')) $('msg').textContent = H.loading;
    if (!connected && $('live-t')) $('live-t').textContent = H.connecting;
    counts(model || { people: [] });
  }
  relabel();
  OfficeView.onLang(relabel);

  function setLive(ok, text) {
    connected = ok;
    $('live').className = ok ? '' : 'off';
    $('live-t').textContent = text || (ok ? OfficeView.hud().live : OfficeView.hud().noLink);
  }

  function apply(snap) {
    if (build !== null && snap.build && snap.build !== build) { location.reload(); return; }
    build = snap.build || build;
    model = { now: snap.t, people: snap.people, servers: snap.servers, serversTitle: snap.serversTitle, rooms: snap.rooms || {}, wire: snap.wire || null, theme: snap.theme, holidays: snap.holidays };
    counts(model);
    view.setModel(model);
    $('msg').style.display = 'none';
    lastMsg = Date.now();
  }

  // the stream: the browser retries a dropped stream by itself, but gives up for good after an error answer (a proxy's 502,
  // a restart); then, and when nothing came for 20 s, the page reconnects itself with a growing pause, and a 401 means sign in again
  let es = null, retry = 1000, again = 0;
  function connect() {
    if (es) { try { es.close(); } catch (err) { /* closing anyway */ } }
    es = new EventSource('/api/stream');
    es.onmessage = (e) => { try { apply(JSON.parse(e.data)); setLive(true); retry = 1000; } catch (err) { /* ignore one bad frame */ } };
    es.onerror = () => { setLive(false); if (es && es.readyState === 2) reconnect(); };
  }
  function reconnect() {
    if (again) return;
    if (es) { try { es.close(); } catch (err) { /* closing anyway */ } es = null; }
    again = setTimeout(async () => {
      again = 0;
      try { const r = await fetch('/api/state', { credentials: 'same-origin', cache: 'no-store' }); if (r.status === 401) { location.reload(); return; } } catch (err) { /* the service is away: try later */ }
      connect();
    }, retry);
    retry = Math.min(15000, retry * 2);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && lastMsg && Date.now() - lastMsg > 20000) reconnect(); });

  function clock() {
    const d = new Date();
    if (location.search.indexOf('demo') >= 0 && OfficeView.hour != null) d.setHours(Math.floor(OfficeView.hour), Math.round((OfficeView.hour % 1) * 60));   // a demo shows its own hour, never the device's
    const h = d.getHours();                                                   // a 12-hour clock, in every language
    $('clock').textContent = (h % 12 || 12) + ':' + String(d.getMinutes()).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
    if (lastMsg && Date.now() - lastMsg > 20000 && location.search.indexOf('demo') < 0) { setLive(false, OfficeView.hud().silentSvc); reconnect(); }
  }

  // full screen and a few buttons in the top bar: zoom, the size of the UI, the language, full screen.
  // In full screen the buttons and the pointer hide after a few quiet seconds and come back on any move or key.
  const fullEl = () => document.fullscreenElement || document.webkitFullscreenElement;
  function toggleFull() {
    const d = document.documentElement;
    if (fullEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else if (d.requestFullscreen) d.requestFullscreen().catch(() => {}); else if (d.webkitRequestFullscreen) d.webkitRequestFullscreen();
  }
  const ICON_FULL = '<svg viewBox="0 0 8 8" width="1em" height="1em" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 0h3v1H1v2H0zM5 0h3v3H7V1H5zM0 5h1v2h2v1H0zM7 5h1v3H5V7h2z"/></svg>';
  const ICON_NOTE = '<svg viewBox="0 0 8 8" width="1em" height="1em" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="M3 0h5v2H4v5H3zM1 5h3v3H1zM6 2h1v1H6z"/></svg>';
  const ICON_QUIET = '<svg viewBox="0 0 8 8" width="1em" height="1em" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 3h2l2-2v6L2 5H0zM5 3.5h3v1H5z"/></svg>';
  const ICON_LOUD = '<svg viewBox="0 0 8 8" width="1em" height="1em" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 3h2l2-2v6L2 5H0zM5 3.5h3v1H5zM6 2.5h1v3H6z"/></svg>';
  const ICON_VOICE = '<svg viewBox="0 0 8 8" width="1em" height="1em" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="M1 0h6v1h1v4H7v1H4L2 8V6H1V5H0V1h1zM2 2h4v1H2zM2 4h3v1H2z" fill-rule="evenodd"/></svg>';
  const ICON_MENU = '<svg viewBox="0 0 8 8" width="1em" height="1em" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 1h8v1H0zM0 3.5h8v1H0zM0 6h8v1H0z"/></svg>';
  const ICON_TRAVEL = '<svg viewBox="0 0 8 8" width="1em" height="1em" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 0h8v1H0zM1 1h1v1H1zM6 1h1v1H6zM2 2h1v1H2zM5 2h1v1H5zM3 3h2v2H3zM2 5h1v1H2zM5 5h1v1H5zM1 6h6v1H1zM0 7h8v1H0z"/></svg>';   // an hourglass: time travel
  const ICON_EXIT = '<svg viewBox="0 0 8 8" width="1em" height="1em" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="M2 0h1v3H0V2h2zM5 0h1v2h2v1H5zM0 5h3v3H2V6H0zM5 5h3v1H6v2H5z"/></svg>';
  function controls() {
    if ($('ctl') || !$('clock')) return;
    const st = document.createElement('style');
    st.textContent = '#ctl { pointer-events: auto; transition: opacity .35s; } #ctl .ctl, #ctl-more { font: inherit; cursor: pointer; line-height: 1; min-width: 2.4em; display: inline-flex; align-items: center; justify-content: center; }'
      + ' #ctl .ctl:focus-visible, #ctl-more:focus-visible { outline: .2em solid #ffd76a; outline-offset: .15em; } #ctl .gap { width: .4em; }'
      + ' body.quiet #ctl { opacity: 0; pointer-events: none; } body.quiet, body.quiet canvas { cursor: none; }'
      // the licensed set's buttons (Modern UI): icon buttons at 16 art px, text on a 24x14 plate, both at the UI's pixel
      + ' #ctl .ctl.ic { width: 2em; height: 2em; min-width: 0; padding: 0 !important; border: 0 !important; border-image: none !important; background: var(--ic) center / 100% 100% no-repeat !important; image-rendering: pixelated; filter: none; }'
      + ' #ctl .ctl.tx, #ctl-more.tx { height: 2em; box-sizing: border-box; padding: 0 .35em !important; border-image: var(--tx) 4 fill / .5em stretch !important; color: #fbe9c8 !important; filter: none; }'
      + ' #ctl .ctl.ic:active, #ctl .ctl.tx:active { transform: translateY(.125em); }'
      + ' #hud .chip, #hud .brand, #hud #clock, #hud #live { white-space: nowrap; }'   // a plate never breaks; the bar takes a smaller step instead (fitHud)
      + ' #hud { padding: .6em .8em; } #hud .chips { gap: .6em; } #hud .chip, #hud .brand, #hud #clock, #hud #live { padding: .3em .45em .15em; border-width: .2em; }'   // the free set: every size in em, so it all follows the font
      // a phone or a narrow window: the counters stay in the bar, the buttons go into a menu under it (fitHud decides)
      + ' #ctl-more { display: none; pointer-events: auto; } body.narrow #ctl-more { display: inline-flex; } body.narrow #ctl, body.narrow #clock, body.narrow #hud .brand { display: none; }'
      + ' body.narrow.menu #ctl { display: grid; grid-template-columns: repeat(4, auto); gap: .5em; position: fixed; top: 3.6em; right: .8em; padding: .6em; z-index: 3;'
      + ' background: #2a1d15f2; border: .2em solid #3b2416; box-shadow: 0 .4em 0 #0006; } body.narrow #ctl .gap { display: none; }'
      + ' body.lean #c-idle, body.bare #c-work { display: none; }'            // still too narrow: the resting count goes first, then the working one
      + ' body.nobrand #hud .brand { display: none; }'   // a full bar: the brand goes, then the air between the buttons; A− A+ always stay
      + ' body.tight #hud .chips { gap: .25em !important; } body.tight #ctl .gap { display: none; } body.tight #hud .chip, body.tight #hud #clock, body.tight #hud #live { padding-left: .3em !important; padding-right: .3em !important; } body.tight #hud #ctl .ctl.ic { padding: 0 !important; } body.tight #hud #ctl .ctl.tx { padding: 0 .15em !important; min-width: 2em; }'
      + ' #ctl [data-k=theme] { white-space: nowrap; } body.narrow #ctl [data-k=theme] { grid-column: 1 / 4; order: -2; } body.narrow #ctl [data-k=travel] { grid-column: 4; order: -1; }';   // the era and its hourglass: in the menu, the top row
    document.head.appendChild(st);
    const box = document.createElement('div'); box.id = 'ctl'; box.className = 'chips';
    const btn = (fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'chip ctl'; b.addEventListener('click', (e) => { e.preventDefault(); fn(); wake(); }); box.appendChild(b); return b; };
    const gap = () => { const s = document.createElement('span'); s.className = 'gap'; box.appendChild(s); return s; };
    const more = document.createElement('button'); more.type = 'button'; more.id = 'ctl-more'; more.className = 'chip ctl';
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('click', (e) => { e.preventDefault(); const open = document.body.classList.toggle('menu'); more.setAttribute('aria-expanded', String(open)); words(); wake(); });
    addEventListener('pointerdown', (e) => {                                 // a tap anywhere else closes the menu
      if (document.body.classList.contains('menu') && !box.contains(e.target) && !more.contains(e.target)) { document.body.classList.remove('menu'); more.setAttribute('aria-expanded', 'false'); words(); }
    });
    const b = {
      out: btn(() => view.zoomBy(-1)), in: btn(() => view.zoomBy(1)), g1: gap(),
      small: btn(() => view.uiBy(-1)), big: btn(() => view.uiBy(1)), g2: gap(),
      music: btn(() => window.OfficeMusic && OfficeMusic.toggle()), quiet: btn(() => window.OfficeMusic && OfficeMusic.quieter()),
      loud: btn(() => window.OfficeMusic && OfficeMusic.louder()), voice: btn(() => window.OfficeVoices && OfficeVoices.toggle()),
      vquiet: btn(() => window.OfficeVoices && OfficeVoices.quieter()), vloud: btn(() => window.OfficeVoices && OfficeVoices.louder()), g3: gap(),
      wire: btn(() => { view.wireToggle(); stats(); words(); }), theme: btn(() => { view.themeNext(); words(); }), travel: btn(() => { view.travelToggle(); words(); }),
      lang: btn(() => view.langNext()), full: btn(toggleFull),
    };
    b.theme.dataset.k = 'theme'; b.travel.dataset.k = 'travel'; b.small.dataset.k = 'ui'; b.big.dataset.k = 'ui'; b.g2.dataset.k = 'ui';
    const eraText = () => (OfficeView.era ? OfficeView.era().text : 'T');   // the theme button names the era on screen: "2077 · Neon"
    let travelSeen = OfficeView.travel ? OfficeView.travel() : false;
    setInterval(() => {                                                      // time travel moves on by itself; the config may turn it on or off
      const s = eraText(); if (b.theme.textContent !== s) b.theme.textContent = s;
      const on = OfficeView.travel ? OfficeView.travel() : false; if (on !== travelSeen) { travelSeen = on; words(); }
    }, 1000);
    b.out.textContent = '-'; b.in.textContent = '+'; b.small.textContent = 'A-'; b.big.textContent = 'A+';
    const F = (window.OFFICE_ASSETS && window.OFFICE_ASSETS.furniture) || {}, PIX = !!F.UI_B_PLUS;
    const ico = (x, key) => { x.className = 'chip ctl ic'; x.style.setProperty('--ic', 'url(' + F[key] + ')'); x.textContent = ''; };
    const tx = (x, on) => { x.className = 'chip ctl tx'; x.style.setProperty('--tx', 'url(' + F[on ? 'UI_B_TEXT_ON' : 'UI_B_TEXT'] + ')'); };
    function words() {
      const H = OfficeView.hud();
      more.innerHTML = ICON_MENU; more.title = H.menu; more.setAttribute('aria-label', H.menu);
      if (PIX) { tx(more, document.body.classList.contains('menu')); more.innerHTML = ICON_MENU; }
      if (PIX) {                                                             // the pack's buttons; a switch that is on turns orange
        const ms = window.OfficeMusic ? OfficeMusic.state() : { on: false }, vs = window.OfficeVoices ? OfficeVoices.state() : { on: false };
        ico(b.out, 'UI_B_MINUS'); ico(b.in, 'UI_B_PLUS'); tx(b.small); tx(b.big); tx(b.lang); tx(b.wire, view.wireState()); b.wire.textContent = 'i'; b.wire.title = H.wireTip; tx(b.theme, OfficeView.theme() !== 'cozy'); b.theme.textContent = eraText(); b.theme.title = H.themeTip;
        tx(b.travel, OfficeView.travel()); b.travel.innerHTML = ICON_TRAVEL; b.travel.title = H.travelTip; b.travel.setAttribute('aria-pressed', String(OfficeView.travel()));
        ico(b.music, ms.on ? 'UI_B_SOUND_ON' : 'UI_B_MUTE'); ico(b.quiet, 'UI_B_DOWN'); ico(b.loud, 'UI_B_UP');
        ico(b.voice, vs.on ? 'UI_B_VOICE_ON' : 'UI_B_VOICE'); ico(b.full, fullEl() ? 'UI_B_FULL_ON' : 'UI_B_FULL');
        ico(b.vquiet, 'UI_B_DOWN'); ico(b.vloud, 'UI_B_UP'); b.vquiet.title = H.voiceQuieter; b.vloud.title = H.voiceLouder;
        b.out.title = H.zoomOut; b.in.title = H.zoomIn; b.small.title = H.uiSmaller; b.big.title = H.uiBigger;
        b.lang.textContent = H.langBtn; b.lang.title = H.langTip; b.full.title = fullEl() ? H.fullExit : H.full;
        b.music.title = ms.on ? H.musicOff : H.musicOn; b.quiet.title = H.quieter; b.loud.title = H.louder; b.voice.title = vs.on ? H.voiceOff : H.voiceOn;
        [b.out, b.in, b.small, b.big, b.music, b.quiet, b.loud, b.voice, b.vquiet, b.vloud, b.wire, b.theme, b.travel, b.lang, b.full].forEach((x) => x.setAttribute('aria-label', x.title));
        return;
      }
      b.wire.textContent = 'i'; b.wire.title = H.wireTip; b.wire.style.opacity = view.wireState() ? '1' : '.55';
      b.theme.textContent = eraText(); b.theme.title = H.themeTip; b.theme.style.opacity = OfficeView.theme() !== 'cozy' ? '1' : '.55';
      b.travel.innerHTML = ICON_TRAVEL; b.travel.title = H.travelTip; b.travel.style.opacity = OfficeView.travel() ? '1' : '.55'; b.travel.setAttribute('aria-pressed', String(OfficeView.travel()));
      b.out.title = H.zoomOut; b.in.title = H.zoomIn; b.small.title = H.uiSmaller; b.big.title = H.uiBigger;
      b.lang.textContent = H.langBtn; b.lang.title = H.langTip;
      b.full.innerHTML = fullEl() ? ICON_EXIT : ICON_FULL; b.full.title = fullEl() ? H.fullExit : H.full;
      const ms = window.OfficeMusic ? OfficeMusic.state() : { on: false };
      b.music.innerHTML = ICON_NOTE; b.music.title = ms.on ? H.musicOff : H.musicOn; b.music.style.opacity = ms.on ? '1' : '.55';
      b.quiet.innerHTML = ICON_QUIET; b.quiet.title = H.quieter; b.loud.innerHTML = ICON_LOUD; b.loud.title = H.louder;
      const vs = window.OfficeVoices ? OfficeVoices.state() : { on: false };
      b.voice.innerHTML = ICON_VOICE; b.voice.title = vs.on ? H.voiceOff : H.voiceOn; b.voice.style.opacity = vs.on ? '1' : '.55';
      b.vquiet.innerHTML = ICON_QUIET; b.vquiet.title = H.voiceQuieter; b.vloud.innerHTML = ICON_LOUD; b.vloud.title = H.voiceLouder;
      [b.out, b.in, b.small, b.big, b.music, b.quiet, b.loud, b.voice, b.vquiet, b.vloud, b.wire, b.theme, b.travel, b.lang, b.full].forEach((x) => x.setAttribute('aria-label', x.title));
    }
    addEventListener('keydown', (e) => { if (/^[iIшШtTеЕ]$/.test(e.key) && !(e.target && /INPUT|TEXTAREA/.test(e.target.tagName || ''))) setTimeout(() => { stats(); words(); }, 0); });
    $('clock').parentNode.insertBefore(box, $('clock'));
    $('clock').parentNode.insertBefore(more, $('clock'));
    words();
    OfficeView.onLang(words);
    if (window.OfficeMusic) OfficeMusic.onChange((st) => {                    // a short note at the top: on with its volume, waiting for a key, or off
      const H = OfficeView.hud(); words();
      view.say(H.music + ' ' + (st.on ? (st.playing ? Math.round(st.vol * 100) + '%' : tapWord(H)) : H.musicOffWord));
    });
    if (window.OfficeVoices) OfficeVoices.onChange((st) => {                  // on, off, or no voice on this device
      const H = OfficeView.hud(); words();
      if (!vtold || vtold.on !== st.on || vtold.vol !== st.vol) view.say(H.voices + ' ' + (st.on ? (st.voices ? Math.round(st.vol * 100) + '%' : H.noVoice) : H.musicOffWord));
      vtold = st;
    });
    let vtold = window.OfficeVoices ? OfficeVoices.state() : null;
    document.addEventListener('fullscreenchange', () => { words(); wake(); setTimeout(() => view.resize(), 60); });
    document.addEventListener('webkitfullscreenchange', () => { words(); wake(); setTimeout(() => view.resize(), 60); });
    // the top bar on one line in every language: when its plates and buttons do not fit (a long language, a TV browser's
    // bigger step), the bar alone takes the next smaller step of the UI pixel, 8 px at a time so the font stays sharp
    let fitSig = '';
    // A phone held upright, or a window that cannot hold the buttons even at the smallest step, gets the menu instead;
    // then the resting and the working counts give way before the font gets small. The waits for you always stay.
    function fitHud() {
      const hud = $('hud');
      if (!hud) return;
      const sig = innerWidth + 'x' + innerHeight + '|' + getComputedStyle(document.documentElement).getPropertyValue('--office-ui') + '|' + hud.textContent;
      if (sig === fitSig) return;
      fitSig = sig;
      const upright = innerHeight > innerWidth * 1.1 || innerWidth < 700;
      // each step: the classes it sets, and whether the font may then go down to its smallest (the pack's font only halves)
      const levels = (upright ? [] : [{ c: [], small: !PIX }, { c: ['nobrand'], small: !PIX }, { c: ['nobrand', 'tight'], third: true, small: !PIX }, { c: ['nobrand', 'tight'], small: true }])
        .concat([{ c: ['narrow'] }, { c: ['narrow', 'lean'] }, { c: ['narrow', 'lean', 'bare'], small: true }]);
      for (let i = 0; i < levels.length; i++) {
        ['narrow', 'lean', 'bare', 'nobrand', 'tight'].forEach((c) => document.body.classList.toggle(c, levels[i].c.indexOf(c) >= 0));
        hud.style.removeProperty('font-size');
        const base = parseFloat(getComputedStyle(hud).fontSize) || 16, step = PIX ? 8 / view.peek().dpr : Math.max(1, Math.round(base / 10));
        const floor = levels[i].small ? (PIX ? 8 : base / 2) : PIX ? (levels[i].third ? base * 0.6 : base) : base * 0.75;   // a count or the brand goes before the font gets small
        const over = () => [...hud.children].reduce((w, c) => w + c.getBoundingClientRect().width, 0) > hud.clientWidth - parseFloat(getComputedStyle(hud).paddingLeft) * 2 - 4;
        for (let px = base; over() && px - step >= floor;) { px -= step; hud.style.setProperty('font-size', px + 'px', 'important'); }
        if (!over()) break;
      }
      if (!document.body.classList.contains('narrow')) document.body.classList.remove('menu');
    }
    window.__fitHud = () => { fitSig = ''; fitHud(); return parseFloat(getComputedStyle($('hud')).fontSize); };   // tests
    OfficeView.onLang(() => setTimeout(fitHud, 0));
    addEventListener('resize', () => setTimeout(fitHud, 80));
    addEventListener('officeui', () => setTimeout(fitHud, 0));                // the zoom changed the UI pixel
    setInterval(fitHud, 1000);                                               // a new count, the clock, a step of the UI: only when the bar changed
    setTimeout(fitHud, 0);
    let quietAt = 0;
    function wake() { document.body.classList.remove('quiet'); quietAt = Date.now() + 4000; }
    ['mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel'].forEach((ev) => addEventListener(ev, wake, { passive: true }));
    setInterval(() => { if (fullEl() && Date.now() > quietAt && !box.contains(document.activeElement)) document.body.classList.add('quiet'); else if (!fullEl()) document.body.classList.remove('quiet'); }, 500);
    wake();
  }

  // the password mode: without the cookie the data answers 401; the page then shows a blurred office of made-up people
  // (the free art: the licensed art also waits for the password) and a plate with the password field
  async function locked() {
    try { const r = await fetch('/api/state', { credentials: 'same-origin', cache: 'no-store' }); return r.status === 401; } catch (e) { return false; }
  }
  function signIn() {
    const H = OfficeView.hud();
    demo(); setLive(false, H.lockTitle.toLowerCase());
    const st = document.createElement('style');
    st.textContent = 'body.locked canvas { filter: blur(1.4vh) brightness(.75) saturate(1.1); transform: scale(1.04); }'
      + ' body.locked #hud { visibility: hidden; } body.locked #msg { display: none !important; }'
      + ' #lock { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; z-index: 5; font-family: OfficePixel, monospace; }'
      + ' #lock form { background: #e4cfa6; color: #24140a; border: .5vh solid #6b4329; outline: .4vh solid #3b2416; box-shadow: 0 1.2vh 0 #0007, inset 0 .5vh 0 #f3e3c2;'
      + ' padding: 3.2vh 3.6vh; display: flex; flex-direction: column; gap: 2vh; min-width: 34vh; font-size: 2.2vh; word-spacing: -.375em; }'
      + ' #lock .t { font-size: 3.2vh; color: #6e3208; text-align: center; letter-spacing: .1em; }'
      + ' #lock input { font: inherit; font-size: 2.6vh; padding: 1.2vh 1.4vh; border: .4vh solid #6b4329; background: #fff7e6; color: #24140a; outline: none; }'
      + ' #lock input:focus { border-color: #c8843e; box-shadow: 0 0 0 .4vh #ffd76a88; }'
      + ' #lock button { font: inherit; font-size: 2.4vh; padding: 1.2vh; border: .4vh solid #3b2416; background: #6b4329; color: #fbe9c8; cursor: pointer; box-shadow: inset 0 .4vh 0 #8a5a3a; }'
      + ' #lock button:focus-visible { outline: .4vh solid #ffd76a; } #lock .e { min-height: 2.4vh; font-size: 1.8vh; color: #922f08; text-align: center; }';
    document.head.appendChild(st);
    document.body.classList.add('locked');
    const box = document.createElement('div'); box.id = 'lock';
    box.innerHTML = '<form autocomplete="on"><div class="t"></div><input type="password" name="password" autocomplete="current-password" required><button type="submit"></button><div class="e" role="alert"></div></form>';
    document.body.appendChild(box);
    const form = box.querySelector('form'), input = box.querySelector('input'), btn = box.querySelector('button'), err = box.querySelector('.e');
    const words = () => { const W = OfficeView.hud(); box.querySelector('.t').textContent = W.lockTitle; input.placeholder = W.lockHint; input.setAttribute('aria-label', W.lockHint); btn.textContent = W.lockBtn; };
    words(); OfficeView.onLang(words);
    input.focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      btn.disabled = true; err.textContent = '';
      try {
        const r = await fetch('/api/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: input.value }) });
        if (r.status === 204) { location.replace('/'); return; }
        err.textContent = r.status === 429 ? OfficeView.hud().lockMany : OfficeView.hud().lockWrong;
      } catch (x) { err.textContent = OfficeView.hud().lockNet; }
      btn.disabled = false; input.select();
    });
  }

  // today's anonymous counts for the wire panel: asked for only while the panel is open, once a minute (the demo has its own)
  let statsAt = 0;
  async function stats() {
    if (!view || !view.wireState() || location.search.indexOf('demo') >= 0 || Date.now() - statsAt < 55000) return;
    statsAt = Date.now();
    try {
      const r = await fetch('/api/stats', { credentials: 'same-origin', cache: 'no-store' });
      if (r.ok) { const d = await r.json(); view.setStats(d && d.days && d.days.length ? d.days[d.days.length - 1] : null); }
    } catch (e) { /* no counts this time */ }
  }

  // fake people for a look without a service: /?demo
  // made-up people of a made-up team (screenshots and a first look; no name here is anyone's real session), their rooms,
  // servers, a stream of datagrams the size the real hook sends, and a day of counts
  function demo() {
    if (window.OfficeDemo) { window.OfficeDemo(apply, setLive); return; }   // a scripted mockup (mock-story.js) takes over
    const en = () => OfficeView.lang() !== 'ru', T0 = Date.now(), L = () => (en() ? 0 : 1);
    const P = [
      { id: 'c1', zone: 'flagship', state: 'work', action: 'edit', n: ['Checkout: retries', 'Оплата: повторы'], d: ['Add a retry budget to the payment client', 'Добавить бюджет повторов в клиент оплаты'], x: ['Run the contract tests', 'Прогнать контрактные тесты'], h: 'laptop' },
      { id: 'c2', zone: 'flagship', state: 'wait', wait: 'permission', n: ['Checkout: fraud rules', 'Оплата: антифрод'], d: ['Tune the velocity rule', 'Настроить правило частоты'], h: 'laptop' },
      { id: 'm1', zone: 'fleet', state: 'work', action: 'run', helpers: 2, n: ['Mobile: release 4.2', 'Мобайл: релиз 4.2'], d: ['Build the release candidate', 'Собрать релиз-кандидат'], x: ['Check the store screenshots', 'Проверить скриншоты для стора'], h: 'buildbox' },
      { id: 'm2', zone: 'fleet', state: 'work', action: 'read', n: ['Mobile: crash triage', 'Мобайл: разбор падений'], h: 'laptop' },
      { id: 'o1', zone: 'upstream', state: 'work', action: 'web', n: ['Parser: unicode fix', 'Парсер: юникод'], d: ['Answer the reviewer', 'Ответить ревьюеру'], h: 'desktop' },
      { id: 'a1', zone: 'programs', state: 'tidy', n: ['Data: nightly report', 'Данные: ночной отчёт'], h: 'buildbox' },
      { id: 'k1', zone: 'content', state: 'think', n: ['Docs: quickstart', 'Доки: быстрый старт'], h: 'desktop' },
      { id: 'g1', zone: 'career', state: 'idle', n: ['Design: icon set', 'Дизайн: иконки'], h: 'desktop' },
      { id: 'h1', zone: 'hub', state: 'watch', n: ['Platform: on-call', 'Платформа: дежурство'], h: 'buildbox' },
      { id: 'h2', zone: 'hub', state: 'work', action: 'run', n: ['Platform: CI cache', 'Платформа: кеш CI'], d: ['Warm the build cache', 'Прогреть кеш сборки'], h: 'buildbox' },
      { id: 'p1', zone: 'personal', state: 'work', action: 'edit', n: ['', ''], where: ['Laptop', 'Ноутбук'], h: 'laptop' },
      { id: 'p2', zone: 'personal', state: 'idle', n: ['', ''], h: 'laptop' },
    ];
    const rooms = { hub: { en: 'Platform', ru: 'Платформа' }, flagship: { en: 'Checkout', ru: 'Оплата' }, fleet: { en: 'Mobile', ru: 'Мобайл' },
      upstream: { en: 'Open source', ru: 'Open source' }, programs: { en: 'Data', ru: 'Данные' }, content: { en: 'Docs', ru: 'Документация' },
      career: { en: 'Design', ru: 'Дизайн' }, personal: { en: 'Side projects', ru: 'Свои проекты' } };
    const KINDS = { edit: 1, run: 1, read: 1, web: 1, browser: 1, agent: 1, ask: 1, other: 1 };
    const wire = { recent: [], accepted: 1186, bytes: 1186 * 214, since: T0 - 6.3 * 3600e3, refused: 0 };
    function send(p, ev, kind, wait) {                                       // the size the real hook's datagram has for this event
      const k = ev.indexOf('ToolUse') > 0 ? (KINDS[kind] ? kind : 'other') : null;
      const body = '{"v":1,"t":"2026-12-03T10:00:00.000Z","host":"' + p.h + '","sid":"0123456789abcdef","proj":"0123456789abcdef","ev":"' + ev
        + '","kind":' + (k ? '"' + k + '"' : 'null') + ',"wait":' + (wait ? '"' + wait + '"' : 'null') + '}';
      const d = { at: Date.now(), sid: p.id, ev, kind: k, wait: wait || null, bytes: body.length + 65, delay: 2 + Math.floor(Math.random() * 7) };
      wire.recent.push(d); if (wire.recent.length > 12) wire.recent.shift(); wire.accepted++; wire.bytes += d.bytes;
    }
    const find = (id) => P.find((q) => q.id === id);
    const seq = [['c1', 'PostToolUse', 'read'], ['h2', 'PreToolUse', 'run'], ['c2', 'Notification', null, 'permission'], ['a1', 'PreCompact'],
      ['m1', 'SubagentStart'], ['o1', 'PreToolUse', 'web'], ['k1', 'UserPromptSubmit'], ['p1', 'PreToolUse', 'edit'], ['c1', 'PreToolUse', 'edit']];
    seq.forEach(([id, ev, kind, wait], i) => { send(find(id), ev, kind, wait); wire.recent[wire.recent.length - 1].at = T0 - (seq.length - i) * 4100; });
    view.setStats({ day: new Date().toISOString().slice(0, 10), sessions_active: 14, compactions: 3,
      waits_for_you: { count: 9, seconds: [12, 25, 31, 38, 42, 66, 90, 140, 300] },
      events_by_kind: { edit: 412, run: 377, read: 509, web: 41, browser: 23, agent: 18, ask: 3, other: 61 }, delivery_ms: { p50: 3, p95: 10 } });
    const servers = () => [{ id: 's1', label: en() ? 'Build server' : 'Сервер сборки', status: 'up' },
      { id: 's2', label: en() ? 'Staging' : 'Стенд', status: 'down', since: T0 - 3 * 3600e3 },
      { id: 's3', label: en() ? 'Test rig' : 'Тестовый стенд', status: 'silent', since: T0 - 40 * 60e3 }];
    const person = (p) => ({ id: p.id, name: p.n[1], name_en: p.n[0], zone: p.zone, state: p.state, action: p.state === 'work' ? p.action : null,
      wait: p.wait || null, helpers: p.helpers || 0, doing: p.d ? p.d[L()] : '', next: p.x ? p.x[L()] : '', where: p.where ? p.where[L()] : '',
      since: T0 - (3 + p.id.charCodeAt(0) % 9) * 60e3, updated: '' });
    const push = () => apply({ t: Date.now(), people: P.map(person), servers: servers(), serversTitle: en() ? 'Server room' : 'Серверная', rooms,
      wire: Object.assign({}, wire, { recent: wire.recent.slice() }) });
    push();
    setLive(true, OfficeView.hud().demo);
    OfficeView.onLang(() => { push(); setLive(true, OfficeView.hud().demo); });
    const set = (id, o, ev, kind, wait) => { Object.assign(find(id), o); send(find(id), ev, kind, wait); };
    const story = [
      [1600, () => { P.push({ id: 'k2', zone: 'content', state: 'work', action: 'edit', n: ['Docs: API reference', 'Доки: справочник API'], h: 'desktop' }); send(find('k2'), 'SessionStart'); }],
      [1600, () => set('k1', { state: 'work', action: 'edit' }, 'PreToolUse', 'edit')],
      [2000, () => set('p2', { state: 'wait', wait: 'input' }, 'Notification', null, 'input')],
      [3000, () => set('a1', { state: 'work', action: 'read' }, 'PreToolUse', 'read')],
      [3000, () => set('c1', { d: ['Run the contract tests', 'Прогнать контрактные тесты'], x: ['Open the pull request', 'Открыть пулл-реквест'] }, 'PostToolUse', 'edit')],
      [3000, () => set('m1', { helpers: 1 }, 'SubagentStop')],
      [3000, () => set('g1', { state: 'work', action: 'browser' }, 'PreToolUse', 'browser')],
    ];
    if (!/[?&]still\b/.test(location.search)) {                              // ?demo&still keeps the opening picture for screenshots
      let at = 0;
      story.forEach(([ms, f]) => { at += ms; setTimeout(() => { f(); push(); }, at); });
      setInterval(() => {                                                    // the working ones keep sending their tool events
        const busy = P.filter((p) => p.state === 'work');
        if (!busy.length) return;
        const p = busy[Math.floor(Math.random() * busy.length)];
        send(p, Math.random() < 0.5 ? 'PreToolUse' : 'PostToolUse', p.action);
        push();
      }, 2300);
    }
  }

  (async function () {
    await OfficeView.ready;
    if (location.search.indexOf('demo') >= 0) {                              // mockups: a time of day, a held camera, a short round
      const q = new URLSearchParams(location.search), fz = /[?&]focus=([\d.]+),([\d.]+)/.exec(location.search);
      if (q.get('hour') != null && !isNaN(+q.get('hour'))) OfficeView.hour = +q.get('hour');
      if (fz) OfficeView.focus = { x: +fz[1], y: +fz[2] }; else if (/^[a-z]+$/.test(q.get('focus') || '')) OfficeView.focus = q.get('focus');
      if (+q.get('tour') > 0) OfficeView.tourMs = +q.get('tour') * 1000;
    }
    view = OfficeView.create(canvas, { reduceMotion: window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches });
    window.__office = view;
    view.onWaitStart((id) => { if (window.OfficeMusic) OfficeMusic.chime(id); });   // a soft bell when someone starts waiting for him
    let askedTap = 0;
    view.onSay((id, line, lang) => {                                         // and each session reads its line in its own voice
      const how = window.OfficeVoices ? OfficeVoices.say(id, line, lang) : 'off';
      if (how === 'asleep' && Date.now() - askedTap > 300000) {              // a page nobody has touched may not speak: say so instead of silence
        askedTap = Date.now(); view.say(voiceHint(), 8000);
      }
    });
    view.start();
    addEventListener('resize', () => view.resize());
    addEventListener('keydown', (e) => { if (e.metaKey || e.ctrlKey || e.altKey || (e.target && /INPUT|TEXTAREA/.test(e.target.tagName || ''))) return; if (e.key === 'f' || e.key === 'F' || e.key === 'а' || e.key === 'А') toggleFull(); else if (window.OfficeMusic && (e.key === 'm' || e.key === 'M' || e.key === 'ь' || e.key === 'Ь')) OfficeMusic.toggle(); else if (window.OfficeVoices && (e.key === 'v' || e.key === 'V' || e.key === 'м' || e.key === 'М')) OfficeVoices.toggle();
      // the voices' own level from a TV remote too: up and down on the pad, 8 and 2 as on a number pad, and . and , on a keyboard
      else if (window.OfficeVoices && /^(ArrowUp|8|\.|ю|Ю)$/.test(e.key) && !e.altKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); OfficeVoices.louder(); }
      else if (window.OfficeVoices && /^(ArrowDown|2|,|б|Б)$/.test(e.key) && !e.altKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); OfficeVoices.quieter(); } });
    controls();
    setInterval(clock, 1000); clock();
    setInterval(stats, 60000); stats();
    if (location.search.indexOf('demo') >= 0) demo();
    else if (await locked()) signIn();
    else connect();
  })();
})();
