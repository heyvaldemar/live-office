/* Live Office renderer: one canvas, no dependencies. Shared by the TV page and the portfolio map.
 *
 * Input is a model of people and servers (see OfficeView.create(...).setModel); the renderer
 * owns everything that moves: it lays rooms out, finds paths on a tile grid and makes people
 * walk to their desks, to the coffee machine, to the door. No teleporting after the first model.
 *
 * Art: LimeZu Modern Office and Modern Interiors when web/assets-limezu.js is present (licensed copy, never committed),
 * otherwise Pixel Agents (MIT) characters and furniture; Press Start 2P (OFL); see THIRD_PARTY.md.
 * Ideas borrowed from Pixel Agents (MIT): 16x32 sheets of 8 frames x 3 directions, tile BFS walking,
 * z-sort by feet line. */
(function () {
  'use strict';
  const T = 16;                    // tile, art pixels
  const SPEED = 38;                // art px per second
  const A = window.OFFICE_ASSETS;
  const FW = 16, FH = 32;
  const ROW = { down: 0, up: 1, right: 2 };
  const COL = A.cols || { walk: [0, 1, 2, 1], stand: 1, type: [3, 4], read: [5, 6], seated: 7 };   // an asset set may bring its own frame layout
  const ANIM = A.anim || {};       // animated strips: name -> [frame width, frames]
  const LW = 10, RW = 10;          // side rooms (kitchen over the server room, lounge over the meeting room), tiles inside the walls
  const POD_H = 6;                 // a row of desk pods: walkway with the far chairs, the desks, the near chairs

  const ZONE_TITLES = {
    hub: 'Штаб', flagship: 'Флагман', fleet: 'Флот', upstream: 'Upstream', programs: 'Программы',
    content: 'Сайт и посты', career: 'Резюме', personal: 'Личные задачи', servers: 'Серверная', kitchen: 'Кухня',
    lounge: 'Лаунж', meeting: 'Переговорка',
  };
  const IDLE_LINES = {
    coffee: ['пью кофе', 'жду, пока сварится', 'наливаю кофе'], table: ['пью кофе', 'обедаю', 'жду чайник'], chat: ['болтаю у окна', 'обсуждаем погоду', 'смеёмся у окна'],
    water: ['поливаю цветы', 'проверяю фикус'], cooler: ['пью воду', 'набираю воду'], book: ['листаю книгу', 'ищу книгу'], print: ['забираю распечатку', 'жду принтер'],
    fridge: ['ищу что-нибудь вкусное', 'достаю йогурт'], sink: ['мою кружку', 'ополаскиваю чашку'], lounge: ['греюсь у камина', 'отдыхаю в кресле', 'смотрю на огонь'],
  };
  const ZONE_ORDER = ['hub', 'flagship', 'fleet', 'upstream', 'programs', 'content', 'career', 'personal'];
  const LIVE = {                   // short first-person lines, the way a character in a game says them
    edit: 'правлю код', run: 'в терминале', browser: 'в браузере', web: 'ищу в сети', read: 'читаю',
    agent: 'зову помощников', ask: 'спрашиваю', other: 'работаю', think: 'думаю', tidy: 'навожу порядок',
    permission: 'жду разрешения!', input: 'жду тебя!', done: 'готово', coffee: 'пью кофе', rest: 'отдыхаю',
    run_wait: 'жду прогон', other_wait: 'говорю по телефону', away: 'ухожу домой', meet: 'созвон команды',
    lounge: 'греюсь у камина', water: 'поливаю цветы', cooler: 'пью воду', book: 'листаю книгу', print: 'забираю распечатку',
    fridge: 'ищу что-нибудь вкусное', sink: 'мою кружку', chat: 'болтаю у окна',
  };

  // what a session says aloud (and in the dialog, mostly): short first-person phrases by event or state, a few variants
  // each, taken in turn; never the map's line, which is long, written for the map and may be days old
  const PHRASES = {
    arrive: ['Привет, я на месте.', 'Пришёл, начинаю.', 'Я тут, приступаю.'],
    edit: ['Правлю код.', 'Вношу правки.', 'Переписываю кусок кода.', 'Сижу в редакторе.'],
    run: ['Запускаю команды.', 'Смотрю, что скажет терминал.', 'Гоняю команды в терминале.'],
    read: ['Читаю, разбираюсь.', 'Изучаю файлы.', 'Вчитываюсь.'], browser: ['Смотрю в браузере.', 'Открыл страницу, проверяю.'],
    web: ['Ищу в сети.', 'Проверяю, что пишут в сети.'], agent: ['Позвал помощников.', 'Раздаю работу помощникам.'],
    ask: ['Хочу кое-что уточнить.', 'Готовлю вопрос.'], other: ['Работаю.', 'Занят делом.', 'Продолжаю.'],
    think: ['Думаю.', 'Секунду, соображаю.', 'Прикидываю, как лучше.'],
    waitYou: ['Нужен твой ответ.', 'Жду тебя.', 'Загляни ко мне, есть вопрос.'], waitPerm: ['Нужно твоё разрешение.', 'Жду разрешения, чтобы продолжить.'],
    done: ['Готово!', 'Закончил.', 'Сделал, можно смотреть.'], left: ['Ухожу. До встречи!', 'На сегодня всё.'],
    waitOthers: ['Жду ответа от других.', 'Жду, пока ответят.'], waitRun: ['Жду, пока пройдёт прогон.', 'Прогон идёт, жду.'],
    rests: ['Отдыхаю.', 'Перерыв.'], newMap: ['Обновил запись на карте.', 'На карте новая запись.'],
    tidy: ['Навожу порядок в памяти.', 'Сжимаю контекст, минутку.', 'Разбираю бумаги на столе.'],
  };
  // a session's own step (its task list, read on the Mac within a minute) said in a frame of the STEP's language on an
  // English screen, so one voice reads the whole line: «Живой офис. Сейчас: фразы, кто что делает. Потом: тесты.» A Russian
  // screen speaks only Russian (his «англ голос выскакивает даже на русской настройке», 2 December): the frame is Russian,
  // and a step written in English is shown, while aloud the session says its kind of work («Правлю код.») in its Russian voice
  const FRAMES = {
    ru: { new: ['Теперь: ', 'Берусь: ', 'Следующий шаг: '], now: ['Сейчас: ', 'Занят: ', 'Делаю: '], then: 'Потом: ', done: ['Готово: ', 'Сделал: ', 'Закончил: '],
      think: ['Обдумываю: ', 'Прикидываю: '], arrive: ['Пришёл. Задача: ', 'На месте, беру: '], waitYou: ['Жду тебя. Задача: ', 'Нужен твой ответ. Задача: '],
      waitPerm: ['Нужно твоё разрешение. Задача: ', 'Жду разрешения. Задача: '] },
    en: { new: ['Now: ', 'On to: ', 'Next step: '], now: ['Working on: ', 'Busy with: ', 'Doing: '], then: 'Then: ', done: ['Done: ', 'Finished: '],
      think: ['Thinking about: '], arrive: ['In. Task: '], waitYou: ['Waiting for you. Task: '], waitPerm: ['Need your permission. Task: '] },
    es: { new: ['Ahora: ', 'Voy con: ', 'Siguiente paso: '], now: ['Trabajo en: ', 'Ocupado con: '], then: 'Luego: ', done: ['Hecho: ', 'Terminé: '],
      think: ['Pensando en: '], arrive: ['Llegué. Tarea: '], waitYou: ['Te espero. Tarea: '], waitPerm: ['Necesito tu permiso. Tarea: '] },
    de: { new: ['Jetzt: ', 'Weiter mit: ', 'Nächster Schritt: '], now: ['Arbeite an: ', 'Beschäftigt mit: '], then: 'Dann: ', done: ['Erledigt: ', 'Fertig: '],
      think: ['Denke nach über: '], arrive: ['Bin da. Aufgabe: '], waitYou: ['Warte auf dich. Aufgabe: '], waitPerm: ['Brauche deine Erlaubnis. Aufgabe: '] },
    fr: { new: ['Maintenant : ', 'Je passe à : ', 'Étape suivante : '], now: ['Je travaille sur : ', 'Occupé avec : '], then: 'Ensuite : ', done: ['Fait : ', 'Terminé : '],
      think: ['Je réfléchis à : '], arrive: ['Arrivé. Tâche : '], waitYou: ['Je t’attends. Tâche : '], waitPerm: ['J’ai besoin de ton accord. Tâche : '] },
    'pt-BR': { new: ['Agora: ', 'Partindo para: ', 'Próximo passo: '], now: ['Trabalhando em: ', 'Ocupado com: '], then: 'Depois: ', done: ['Feito: ', 'Terminei: '],
      think: ['Pensando em: '], arrive: ['Cheguei. Tarefa: '], waitYou: ['Esperando você. Tarefa: '], waitPerm: ['Preciso da sua permissão. Tarefa: '] },
    'zh-CN': { new: ['现在：', '接着做：', '下一步：'], now: ['正在做：', '忙着：'], then: '然后：', done: ['完成：', '做好了：'],
      think: ['在想：'], arrive: ['到了。任务：'], waitYou: ['等你。任务：'], waitPerm: ['需要你的许可。任务：'] },
    ja: { new: ['今から：', '次は：', '次のステップ：'], now: ['作業中：', '取り組み中：'], then: 'そのあと：', done: ['完了：', '終わった：'],
      think: ['考え中：'], arrive: ['到着。タスク：'], waitYou: ['あなたを待っています。タスク：'], waitPerm: ['許可が必要です。タスク：'] },
  };
  const STEP_FRAME = { step: 'new', done: 'done', think: 'think', arrive: 'arrive', waitYou: 'waitYou', waitPerm: 'waitPerm',
    edit: 'now', run: 'now', read: 'now', browser: 'now', web: 'now', agent: 'now', ask: 'now', other: 'now' };
  // said in the dialog, never aloud: comings and goings, rests and pauses tell him nothing about the work
  const QUIET = new Set(['arrive', 'left', 'rests', 'newMap', 'think', 'waitOthers', 'waitRun', 'tidy']);
  const CYR = /[\u0400-\u04ff]/g, LAT = /[a-z]/gi;
  const scriptOf = (s) => {                                               // 'ru' or 'en' by the letters most of the text is written in
    const cyr = (String(s).match(CYR) || []).length, lat = (String(s).match(LAT) || []).length;
    return cyr >= 3 || (cyr && cyr >= lat) ? 'ru' : lat ? 'en' : null;   // a Russian word makes it Russian: «Прогнать e2e на AWS»
  };
  const lowFirst = (s) => (/^[А-ЯЁ][а-яё]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);   // «Фразы» after a colon, but «API» and «Kyverno» stay
  const ended = (s) => (/[.!?…]$/.test(s) ? s : s + '.');

  const imgs = {};
  let castImg = null, castCtx = null;
  const skinOf = [];                // per look: a skin colour sampled from the sheet

  // looks put together from Character Generator layers (A.parts, the licensed bundle): a session's id picks its body, eyes,
  // outfit and its colour, hairstyle and its colour, and now and then glasses, a beard or moustache in the hair's colour,
  // or a beanie; the same id gets the same look on every screen and after every reload. Looks are painted into rows of a
  // cast canvas, one row per session present; a row is reused after its session leaves. Without parts: the premade cast.
  const PARTS = A.parts || null, PG = PARTS && PARTS.pg && PARTS.pg.sheet ? PARTS.pg : null;
  let partsImg = null, pgImg = null, slotCap = 0, faceImg = null, faceCtx = null;
  const lookSlot = new Map(), freeSlots = [];
  function castRows(n) {                                                     // the cast canvas (and the portraits), grown to n rows of looks
    if (n <= slotCap) return;
    const c = document.createElement('canvas'); c.width = 400; c.height = n * 96;
    const x = c.getContext('2d', { willReadFrequently: true });
    if (castImg) x.drawImage(castImg, 0, 0);
    castImg = c; castCtx = x;
    if (PG) {
      const f = document.createElement('canvas'); f.width = PG.w; f.height = n * PG.h;
      const fx = f.getContext('2d');
      if (faceImg) fx.drawImage(faceImg, 0, 0);
      faceImg = f; faceCtx = fx;
    }
    slotCap = n;
  }
  const palCache = new WeakMap();
  function palMap(pal) {                                                     // [[from, to] rrggbbaa] -> Map(uint32 -> [r, g, b, a])
    let m = palCache.get(pal);
    if (!m) {
      m = new Map(); pal.forEach(([f, t]) => m.set(parseInt(f, 16) >>> 0, [parseInt(t.slice(0, 2), 16), parseInt(t.slice(2, 4), 16), parseInt(t.slice(4, 6), 16), parseInt(t.slice(6, 8), 16)]));
      palCache.set(pal, m);
    }
    return m;
  }
  let tint = null;
  function layer(set, img, dst, i, pal, y0) {                                // one layer strip onto a look row, recoloured by a palette swap
    const w = set.w, h = set.h, sx = (i % set.perRow) * w, sy = Math.floor(i / set.perRow) * h;
    if (!pal || !pal.length) { dst.drawImage(img, sx, sy, w, h, 0, y0, w, h); return; }
    if (!tint) { tint = document.createElement('canvas'); tint.width = 400; tint.height = 96; tint.x = tint.getContext('2d', { willReadFrequently: true }); }
    tint.x.clearRect(0, 0, w, h); tint.x.drawImage(img, sx, sy, w, h, 0, 0, w, h);
    const im = tint.x.getImageData(0, 0, w, h), d = im.data, m = palMap(pal);
    for (let k = 0; k < d.length; k += 4) {
      if (!d[k + 3]) continue;
      const to = m.get(((d[k] << 24) | (d[k + 1] << 16) | (d[k + 2] << 8) | d[k + 3]) >>> 0);
      if (to) { d[k] = to[0]; d[k + 1] = to[1]; d[k + 2] = to[2]; d[k + 3] = to[3]; }
    }
    tint.x.putImageData(im, 0, 0); dst.drawImage(tint, 0, 0, w, h, 0, y0, w, h);
  }
  function dressOf(id) {                                                     // a session's choices, from its id alone
    const P = PARTS, r = (salt, n) => mix32(hash(salt + id)) % n;
    const o = r('o', P.outfit.length), hc = r('c', P.hairPal.length), x = r('x', 100), y = r('y', 100);
    return { b: r('b', P.body.length), e: r('e', P.eyes.length), o, ov: r('v', P.outfit[o][1].length + 1), h: r('h', P.hair.length), hc,
      beard: x < 14 ? P.beardOf[hc] : -1, mus: x >= 14 && x < 22 ? P.beardOf[hc] : -1,
      g: y < 24 ? r('g', P.glasses.length) : -1, n: y >= 90 ? r('n', P.beanie.length) : -1 };
  }
  function layersOf(d, S, withOutfit) {                                      // the same choices as layers of a set (the figure, or its portrait)
    const L = [[S.body[d.b]], [S.eyes[d.e]]];
    if (withOutfit) { const of = S.outfit[d.o]; L.push([of[0], d.ov ? of[1][d.ov - 1] : null]); }
    if (d.beard >= 0) L.push([S.beard[d.beard]]); else if (d.mus >= 0) L.push([S.mustache[d.mus]]);
    L.push([S.hair[d.h], PARTS.hairPal[d.hc]]);
    if (d.g >= 0) L.push([S.glasses[d.g]]);
    if (d.n >= 0) L.push([S.beanie[d.n]]);
    return L;
  }
  function lookFor(id) {                                                     // a cast row wearing this session's look (counted per view that shows it)
    const had = lookSlot.get(id);
    if (had) { had.n++; return had.k; }
    const k = freeSlots.length ? freeSlots.pop() : lookSlot.size;
    if (k >= slotCap) castRows(Math.max(16, slotCap * 2, k + 1));
    const d = dressOf(id);
    castCtx.clearRect(0, k * 96, 400, 96);
    layersOf(d, PARTS, true).forEach(([i, pal]) => layer(PARTS, partsImg, castCtx, i, pal, k * 96));
    if (faceCtx && pgImg) { faceCtx.clearRect(0, k * PG.h, PG.w, PG.h); layersOf(d, PG, false).forEach(([i, pal]) => layer(PG, pgImg, faceCtx, i, pal, k * PG.h)); }
    const sk = A.skinAt || [7, 17], px = castCtx.getImageData(sk[0], k * 96 + sk[1], 1, 1).data;
    skinOf[k] = 'rgb(' + px[0] + ',' + px[1] + ',' + px[2] + ')';
    lookSlot.set(id, { k, n: 1 });
    return k;
  }
  function dropLook(id) { const s = lookSlot.get(id); if (s && --s.n <= 0) { freeSlots.push(s.k); lookSlot.delete(id); } }
  function mix32(h) { h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b); h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b); return (h ^ (h >>> 16)) >>> 0; }

  // ---------------------------------------------------------------- themes: eras of the same office
  // The people, their desks, the events, the signs and the bubbles are the same in every theme; a theme only paints. The set's
  // pieces take the era's colours (each colour graded once in Oklab when the theme is first shown, nothing per frame), and the
  // theme brings its floors, walls, the view through the windows, the light, the monitors and a few props drawn here: no new
  // art. A wait is the same amber in every era. T (Е), the T button or ?theme= switch; the browser keeps a choice made by key;
  // the service's config may name the default ("theme"). Time travel goes through the eras by itself, with a jump between
  // them: off unless someone turns it on (the hourglass button, Shift+T, ?travel=<minutes>, ?theme=travel, or the config's
  // "default": "travel"); the browser keeps that choice too.
  const THEME_IDS = ['cozy', 'neon', 'mainframe', 'cubicles'];
  const ERAS = ['mainframe', 'cubicles', 'cozy', 'neon'];                    // the time-travel order: the 1970s, the 1990s, today, tomorrow
  const THEME_KEYS = ['cozy', 'neon', 'mainframe', 'cubicles', 'travel'];   // the names a theme goes by; 'travel' turns time travel on
  const T_ORDER = ['cozy', 'neon', 'mainframe', 'cubicles'];                 // the order T goes through
  const THEME_ALIAS = { today: 'cozy', '1970s': 'mainframe', '70s': 'mainframe', '1990s': 'cubicles', '90s': 'cubicles', tomorrow: 'neon', time: 'travel' };
  const BASE = {}, SETS = {};                                                 // the set's own pieces as loaded; theme id -> its graded pieces
  const TS = { id: 'cozy', mode: 'cozy', src: 'none', auto: false, asrc: 'none', ver: 0, cfg: null, every: 10 * 60000, travel: null, jump: null, note: null };
  function themeId(s) { s = String(s || '').toLowerCase(); s = THEME_ALIAS[s] || s; return THEME_KEYS.indexOf(s) >= 0 ? s : null; }
  function themeClock() { const c = window.OfficeView && window.OfficeView.themeClock; return c ? c() : Date.now(); }   // tests move it
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const gam = (c) => Math.max(0, Math.min(255, Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055))));
  function lchOf(r, g, b) {                                                   // sRGB -> Oklch (L 0-1, C, h in degrees)
    r = lin(r); g = lin(g); b = lin(b);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
      s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180 / Math.PI + 360) % 360];
  }
  function rgbOf(L, C, h) {                                                   // Oklch -> sRGB, clipped
    const A = C * Math.cos(h * Math.PI / 180), B = C * Math.sin(h * Math.PI / 180);
    const l = Math.pow(L + 0.3963377774 * A + 0.2158037573 * B, 3), m = Math.pow(L - 0.1055613458 * A - 0.0638541728 * B, 3), s = Math.pow(L - 0.0894841775 * A - 1.2914855480 * B, 3);
    return [gam(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), gam(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), gam(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)];
  }
  function hexOf(c) { return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join(''); }
  function lch(L, C, h) { return hexOf(rgbOf(L, C, h)); }
  function pull(h, to, k) { const d = ((to - h + 540) % 360) - 180; return (h + d * k + 360) % 360; }   // a hue part of the way to another
  function eraGrade(f) {                                                     // (L, C, h) -> [L, C, h], cached per colour
    const cache = new Map();
    return (r, g, b) => {
      const key = (r << 16) | (g << 8) | b;
      let v = cache.get(key);
      if (!v) { const [L, C, h] = lchOf(r, g, b), o = f(L, C, h); v = rgbOf(Math.max(0, Math.min(1, o[0])), Math.max(0, o[1]), o[2]); cache.set(key, v); }
      return v;
    };
  }
  function gradeImg(img, fn) {                                               // a piece of the set in the era's colours, once
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    if (!c.width || !c.height) return img;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const im = g.getImageData(0, 0, c.width, c.height), d = im.data;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3]) { const v = fn(d[i], d[i + 1], d[i + 2]); d[i] = v[0]; d[i + 1] = v[1]; d[i + 2] = v[2]; }
    g.putImageData(im, 0, 0);
    return c;
  }
  // each era's grade: the set's own colours moved toward the era's (Oklch hue: red 29, orange 55, yellow 105, green 140, cyan 195, blue 265)
  const GRADES = {
    mainframe: {                                                             // faded warm film: beige greys, orange, mustard, avocado, teal, brown
      body: (L, C, h) => {
        if (C < 0.03) return [0.07 + L * 0.88, C * 0.6 + 0.018, 75];
        const to = h >= 15 && h < 80 ? 58 : h >= 80 && h < 120 ? 92 : h >= 120 && h < 225 ? 118 : h >= 225 && h < 290 ? 205 : 38;
        return [0.07 + L * 0.88, C * (to === 205 ? 0.6 : 0.85), pull(h, to, 0.55)];
      },
    },
    cubicles: {                                                              // a 1990s office: putty and grey, teal, mauve, navy, a little burgundy
      body: (L, C, h) => {
        if (C < 0.03) return [0.05 + L * 0.9, C * 0.4 + 0.01, 92];
        const to = h >= 300 || h < 40 ? 352 : h < 100 ? 82 : h < 225 ? 192 : 262;
        return [0.05 + L * 0.9, C * 0.55, pull(h, to, 0.5)];
      },
    },
    neon: {                                                                  // night: the room dark and violet, bright colours kept as lights
      body: (L, C, h) => (L > 0.8 && C > 0.07 ? [L * 0.95, Math.min(0.32, C * 1.4), pull(h, h > 100 && h < 250 ? 200 : 335, 0.5)]
        : [0.03 + L * 0.5, C * 0.5 + 0.035, pull(h, 290, 0.65)]),
      glow: (L, C, h) => [Math.min(1, L * 1.02), C * 1.2, pull(h, h > 90 && h < 250 ? 200 : 330, 0.3)],   // screens, the fire, the fish: they give light
      ui: (L, C, h) => (L > 0.66 ? [0.2, 0.055, 292] : L > 0.42 ? [0.15, 0.06, 296] : [0.8, 0.15, 205]),   // plates: dark glass with a cyan rim
    },
  };
  const GLOW_KEYS = /^(A_SCREEN|A_FIRE|A_FISH|A_WALL|A_TV|A_SERVER|UI_(?!FRAME|PLATE))/;
  const SETS_WIP = {};
  function themeSet(id, budget) {                                            // the set's pieces as this theme shows them; budget (ms): only some now
    if (id === 'cozy' || !GRADES[id]) return BASE;
    if (SETS[id]) return SETS[id];
    const G = GRADES[id], w = SETS_WIP[id] || (SETS_WIP[id] = { body: eraGrade(G.body), glow: G.glow ? eraGrade(G.glow) : null, ui: G.ui ? eraGrade(G.ui) : null, out: {}, keys: Object.keys(BASE) });
    const t0 = performance.now();
    while (w.keys.length) {
      if (budget != null && performance.now() - t0 > budget) return null;
      const k = w.keys.shift(), im = BASE[k];
      if (/^UI_(FRAME|PLATE)/.test(k)) w.out[k] = gradeImg(im, w.ui || w.body);
      else if (GLOW_KEYS.test(k)) w.out[k] = w.glow ? gradeImg(im, w.glow) : /^UI_/.test(k) ? im : gradeImg(im, w.body);
      else w.out[k] = gradeImg(im, w.body);
    }
    SETS[id] = w.out; delete SETS_WIP[id];
    return w.out;
  }
  function eraYear(id) {                                                     // the year an era stands for; today is the office's own year
    if (id === 'mainframe') return 1975;
    if (id === 'cubicles') return 1995;
    if (id === 'neon') return 2077;
    const V = window.OfficeView || {}, q = typeof V.date === 'string' ? /^(\d{4})-/.exec(V.date) : /[?&]date=(\d{4})-\d\d-\d\d\b/.exec(location.search || '');
    return q ? +q[1] : new Date().getFullYear();
  }
  function eraNow() {                                                        // what the top bar says of the era on screen: "2077 · Neon"
    const id = TS.id, name = (HUD.eraTag || {})[id] || id, year = eraYear(id);
    return { id, year, name, text: year + ' · ' + name };
  }
  function paintTheme(id) {                                                  // the theme the page shows from the next frame
    if (!THEME_IDS.includes(id)) id = 'cozy';
    const set = themeSet(id);
    Object.keys(BASE).forEach((k) => { imgs[k] = set[k]; });
    TS.id = id; TS.ver++;
    hudTheme();
  }
  function travelQuery() {                                                   // ?travel=<minutes> turns it on at that pace, ?travel=off (or 0) off
    const q = /[?&]travel=(off|[\d.]+)/i.exec(location.search || '');
    return !q ? null : q[1].toLowerCase() === 'off' || !(+q[1] > 0) ? { on: false } : { on: true, min: +q[1] };
  }
  function travelEvery() {
    const q = travelQuery(), cfg = TS.cfg && +TS.cfg.every_min;
    const min = q && q.min ? q.min : cfg > 0 ? cfg : 10;
    return Math.max(0.1, Math.min(24 * 60, min || 10)) * 60000;
  }
  function startJump(to, ms) {                                               // the picture tears, flashes and comes back in the other era
    if (to === TS.id && !TS.jump) return;
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    TS.jump = { t0: themeClock(), dur: reduce ? 400 : ms, from: TS.id, to, switched: false };
  }
  function keep(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* kept for the visit */ } }
  function kept(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } }
  function cfgId() { return TS.cfg ? TS.cfg.id : null; }
  function setThemeMode(mode, how) {                                         // an era (how.by: 'key' is remembered, 'url', 'cfg', 'init'; jump: animate)
    mode = themeId(mode) || 'cozy';
    if (mode === 'travel') { setTravel(true, how); return; }                 // the old name: time travel on, from the era on screen
    TS.mode = mode; TS.src = how.by;
    if (how.by === 'key') keep('office.theme', { id: mode, over: cfgId() });
    TS.every = travelEvery();
    if (TS.auto) TS.travel = { t0: themeClock() - Math.max(0, ERAS.indexOf(mode)) * TS.every };   // travelling on from the era picked
    if (how.jump && TS.ready) startJump(mode, 900); else { TS.jump = null; paintTheme(mode); }
    if (how.by === 'key' && !TS.jump) TS.note = { at: themeClock(), mode, era: null };
  }
  function setTravel(on, how) {                                              // time travel on or off; off stays in the era on screen
    TS.auto = !!on; TS.asrc = how.by;
    if (how.by === 'key') keep('office.travel', { on: TS.auto, over: cfgId() });
    TS.every = travelEvery();
    if (TS.auto) {
      const from = TS.jump ? TS.jump.to : TS.id;
      const at = how.jump ? (ERAS.indexOf(from) + 1) % ERAS.length : Math.max(0, ERAS.indexOf(from));   // a key goes on to the next era at once
      TS.travel = { t0: themeClock() - at * TS.every };
      TS.mode = ERAS[at];
      if (how.jump && TS.ready) { startJump(ERAS[at], 1700); TS.jump.first = true; } else if (ERAS[at] !== TS.id) { TS.jump = null; paintTheme(ERAS[at]); }
    } else {
      TS.travel = null;
      TS.mode = TS.jump ? TS.jump.to : TS.id;
      if (how.by === 'key') { keep('office.theme', { id: TS.mode, over: cfgId() }); TS.note = { at: themeClock(), mode: TS.mode, era: null, off: true }; }
    }
  }
  function themeInit() {                                                     // the era: ?theme=, a choice made here by key, the config; time travel: the same
    const q = /[?&]theme=([a-z0-9]+)/i.exec(location.search || ''), fromUrl = q && themeId(q[1]), cid = cfgId(), tq = travelQuery();
    const k = kept('office.theme'), kt = kept('office.travel');
    const keptId = k && themeId(k.id) && (k.over || null) === cid ? themeId(k.id) : null;
    const keptTravel = kt && typeof kt.on === 'boolean' && (kt.over || null) === cid ? kt.on : keptId === 'travel' ? true : null;   // 1.2's T kept 'travel'
    const era = fromUrl && fromUrl !== 'travel' ? fromUrl : keptId && keptId !== 'travel' ? keptId : cid && cid !== 'travel' ? cid : 'cozy';
    const by = fromUrl && fromUrl !== 'travel' ? 'url' : keptId && keptId !== 'travel' ? 'kept' : cid && cid !== 'travel' ? 'cfg' : 'init';
    const auto = fromUrl === 'travel' || (tq ? tq.on : keptTravel != null ? keptTravel : cid === 'travel');
    const aby = fromUrl === 'travel' || tq ? 'url' : keptTravel != null ? 'kept' : cid === 'travel' ? 'cfg' : 'init';
    TS.auto = false; TS.travel = null;
    setThemeMode(era, { by });
    if (auto) setTravel(true, { by: aby }); else TS.asrc = aby;
  }
  function themeConfig(v) {                                                  // "theme" of the service's config: "neon" or {"default": "travel", "every_min": 15}
    const id = themeId(v && typeof v === 'object' ? v.default : v), every = v && typeof v === 'object' ? +v.every_min || null : null;
    const key = (id || '') + ':' + (every || '');
    if (key === (TS.cfg ? TS.cfg.key : ':')) return;
    TS.cfg = id || every ? { id, every_min: every, key } : null;
    themeInit();
  }
  function themeTick() {                                                     // every frame: the travel's next era, the jump's progress
    const now = themeClock();
    if (TS.travel && !TS.jump) {
      const k = (now - TS.travel.t0) / TS.every, want = ERAS[Math.floor(k) % ERAS.length];
      if (want && want !== TS.id) startJump(want, 1700);
      else if (TS.ready && k % 1 > 0.6) themeSet(ERAS[(Math.floor(k) + 1) % ERAS.length], 3);   // the next era's colours, a little each frame, well before the jump
    }
    const j = TS.jump;
    if (j) {
      const p = (now - j.t0) / j.dur;
      if (!j.switched && TS.ready) themeSet(j.to, 8);                       // grade while the picture tears, the rest at the switch
      if (!j.switched && p >= 0.42) { j.switched = true; paintTheme(j.to); if (TS.auto) TS.mode = j.to; TS.note = { at: now, mode: TS.mode, era: j.to, travel: TS.auto, first: j.first }; }
      if (p >= 1) TS.jump = null;
    }
  }
  let hudSheet = null;
  function hudTheme() {                                                      // the HUD chips of the TV page follow the theme's plates
    if (!document.head || !document.getElementById('hud')) return;
    if (!hudSheet) { hudSheet = document.createElement('style'); document.head.appendChild(hudSheet); }
    const u = imgs.UI_PLATE, neon = TS.id === 'neon';
    let css = '';
    if (TS.id !== 'cozy' && u && u.toDataURL) css += ' .chip, .brand, #clock, #live { border-image-source: url(' + u.toDataURL() + ') !important; }';
    if (neon) css += ' html, body { background: #0b0918 !important; } .chip, .brand, #clock, #live { color: #efe8ff !important; } .chip b { color: #7fe8ff !important; }'
      + ' #ctl .ctl.ic, #ctl .ctl.tx { filter: brightness(.62) saturate(1.6) hue-rotate(235deg) !important; }';
    else if (TS.id === 'mainframe') css += ' html, body { background: #2a1a0e !important; }';
    else if (TS.id === 'cubicles') css += ' html, body { background: #1c2028 !important; }';
    hudSheet.textContent = css;
  }

  function loadAll() {
    const jobs = [];
    const load = (uri) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = uri; });
    if (PARTS) jobs.push(Promise.all([load(PARTS.sheet), PG ? load(PG.sheet) : null]).then(([i, g]) => { partsImg = i; pgImg = g; castRows(16); }));
    else jobs.push(load(A.cast).then((i) => {
      castImg = i;
      const c = document.createElement('canvas'); c.width = i.width; c.height = i.height;
      castCtx = c.getContext('2d', { willReadFrequently: true }); castCtx.drawImage(i, 0, 0);
      for (let k = 0; k < A.looks; k++) {
        const d = castCtx.getImageData((A.skinAt || [6, 12])[0], k * 96 + (A.skinAt || [6, 12])[1], 4, 2).data;   // cheek area of the front standing frame (col 0)
        skinOf.push('rgb(' + d[0] + ',' + d[1] + ',' + d[2] + ')');
      }
    }));
    Object.keys(A.furniture).forEach((k) => jobs.push(load(A.furniture[k]).then((i) => { imgs[k] = i; })));
    if (A.font && document.fonts && window.FontFace) {
      // Press Start 2P with a plain lowercase t (web/officepixel.ttf, tools/build_font.py); where that file is missing (the portfolio map) the original from the art bundle
      const ps = () => new FontFace('OfficePixel', 'url(' + A.font + ')').load().then((ff) => document.fonts.add(ff));
      jobs.push(new FontFace('OfficePixel', 'url(officepixel.ttf)').load().then((ff) => document.fonts.add(ff), ps).catch(() => {}));
    }
    return Promise.all(jobs).then(() => { Object.keys(imgs).forEach((k) => { BASE[k] = imgs[k]; }); TS.ready = true; hudStyle(); themeInit(); });
  }
  function hudStyle() {                                                      // the HUD chips of the TV page wear the set's plates too
    const u = A.furniture && A.furniture.UI_PLATE;
    if (!u || !document.head || !document.getElementById('hud')) return;
    const st = document.createElement('style');
    st.textContent = '#hud { font-size: var(--office-ui, 16px) !important; word-spacing: -.375em; padding: .6em .8em !important; } #hud .chips { gap: .6em !important; }'
      + ' .chip, .brand, #clock, #live { border-style: solid !important; border-width: .5em !important; border-image: url(' + u + ') 4 fill / .5em stretch !important;'
      + ' background: none !important; box-shadow: none !important; color: #3b2414 !important; padding: .3em .45em .15em !important; image-rendering: pixelated; letter-spacing: 0 !important; line-height: 1 !important; }'
      + ' .chip b { color: #8a4a12 !important; margin-right: .7em !important; } #live i { width: .7em !important; height: .7em !important; }'
      + ' .chip.wait { filter: sepia(.6) saturate(2.2) hue-rotate(-18deg); } .brand { filter: hue-rotate(55deg) saturate(.8); }';
    document.head.appendChild(st);
  }

  const NICK = ['Енот', 'Лис', 'Сова', 'Ёж', 'Кит', 'Бобр', 'Панда', 'Барсук', 'Филин', 'Выдра', 'Белка', 'Хомяк', 'Сокол', 'Тюлень', 'Пингвин', 'Лось', 'Заяц', 'Кот', 'Медведь', 'Дрозд'];
  const P8 = (v) => Math.max(8, Math.round(v / 8) * 8);   // the font is drawn on its 8 px grid, or it blurs
  function displayName(p) { return p.name || (NICK[(p.nick || 0) % NICK.length] + (p.where ? ' · ' + term(p.where) : '')); }   // a session without a name: its nickname and where it runs
  // languages: English by default, Russian (the words above); ?lang=ru, the L key or the button switch it, and the browser keeps the choice
  const LIVE3 = { edit: 'правит код', run: 'в терминале', browser: 'в браузере', web: 'ищет в сети', read: 'читает', agent: 'зовёт помощников', ask: 'спрашивает', other: 'работает' };
  const U = {
    recent: 'НЕДАВНО', quiet: 'в офисе тихо', quietFeed: 'пока тихо', justNow: 'сейчас', minAgo: ' мин назад', hAgo: ' ч назад', dAgo: ' дн назад', min: ' мин', h: ' ч', d: ' дн',
    zoom: 'масштаб ', whole: 'весь офис', uiSize: 'интерфейс ×',
    online: 'в сети', down: 'нет связи', silent: 'молчит', nodata: 'нет данных',
    arrive: 'пришёл в офис', left: 'ушёл домой', done: 'закончил', waitYou: 'ждёт тебя', waitPerm: 'ждёт разрешения', waitOthers: 'ждёт других', waitRun: 'ждёт прогон',
    newMap: 'новая запись на карте', step: 'новый шаг', works: 'работает', rests: 'отдыхает', tidy: 'сжимает контекст', helper: 'помощник', waitsBanner: ' ждёт тебя', since: 'с ', terms: {},
    wireTitle: 'ЧТО УШЛО С МАШИН', wireDg: ['датаграмма', 'датаграммы', 'датаграмм'], wireFor: 'за ', wireRefused: 'отклонено ', wireNone: 'пока ничего не пришло',
    wireToday: 'СЕГОДНЯ', wireSess: ['сессия', 'сессии', 'сессий'], wireTools: ['вызов инструмента', 'вызова инструментов', 'вызовов инструментов'],
    wireWaited: 'ждали тебя ', wireTimes: ['раз', 'раза', 'раз'], wireMedian: 'медиана ', wireSec: ' с', wireCompact: ['сжатие', 'сжатия', 'сжатий'], wireDelivery: 'доставка ',
    wireFields: 'поля: v t host sid proj ev kind wait', wireNever: 'никогда: ввод инструментов, команды, пути, промпты, вывод', wireOn: 'провод: видно', wireOff: 'провод: скрыт',
    themes: { cozy: 'Уютный офис', neon: 'Неоновая ночь', mainframe: 'Зал ЭВМ', cubicles: 'Кубиклы', travel: 'Путешествие во времени' }, travelOff: 'Путешествие во времени: выкл',
    eras: { mainframe: '1970-е', cubicles: '1990-е', cozy: 'Сегодня', neon: 'Завтра' },
  };
  const HUD = { brand: 'ОФИС', title: 'Офис', work: ['работает', 'работают', 'работают'], wait: ['ждёт тебя', 'ждут тебя', 'ждут тебя'], idle: ['отдыхает', 'отдыхают', 'отдыхают'],
    live: 'в эфире', noLink: 'нет связи с сервисом', silentSvc: 'сервис молчит', connecting: 'подключаюсь', loading: 'загружаю офис…', demo: 'демо',
    eraTag: { mainframe: 'ЭВМ', cubicles: 'Кубиклы', cozy: 'Сегодня', neon: 'Неон' }, menu: 'меню', zoomOut: 'отдалить (−, колесо)', zoomIn: 'приблизить (+, колесо)', uiSmaller: 'интерфейс мельче ([)', uiBigger: 'интерфейс крупнее (])',
    langBtn: 'RU', langTip: 'язык: русский, следующий {next} (L)', full: 'во весь экран (F)', fullExit: 'выйти из полного экрана (F, Esc)',
    musicOn: 'включить музыку (M)', musicOff: 'выключить музыку (M)', quieter: 'тише', louder: 'громче', music: 'музыка', musicOffWord: 'выкл', tapToPlay: 'нажми любую кнопку', tapScreen: 'коснись экрана', wireTip: 'что ушло с машин (I)', voiceOn: 'включить голоса (V)', voiceOff: 'выключить голоса (V)', voiceQuieter: 'голоса тише (↓, 2)', voiceLouder: 'голоса громче (↑, 8)', voices: 'голоса', noVoice: 'на этом устройстве нет голосов',
    travelTip: 'эпохи меняются сами (Shift+T)', themeTip: 'тема и эпоха (T)', lockTitle: 'ОФИС', lockHint: 'Пароль', lockBtn: 'войти', lockWrong: 'не тот пароль', lockMany: 'много попыток, подожди пару минут', lockNet: 'нет связи с сервисом' };
  const I18N = {
    ru: { name: 'Русский', zones: Object.assign({}, ZONE_TITLES), live: Object.assign({}, LIVE), live3: Object.assign({}, LIVE3), idle: JSON.parse(JSON.stringify(IDLE_LINES)),
      phrases: JSON.parse(JSON.stringify(PHRASES)),
      nick: NICK.slice(), ui: JSON.parse(JSON.stringify(U)), hud: JSON.parse(JSON.stringify(HUD)) },
    en: { name: 'English',
      zones: { hub: 'HQ', flagship: 'Flagship', fleet: 'Fleet', upstream: 'Upstream', programs: 'Programs', content: 'Site & posts', career: 'Resume', personal: 'Personal',
        servers: 'Server room', kitchen: 'Kitchen', lounge: 'Lounge', meeting: 'Meeting room' },
      live: { edit: 'editing code', run: 'in the terminal', browser: 'in the browser', web: 'searching the web', read: 'reading', agent: 'calling helpers', ask: 'asking',
        other: 'working', think: 'thinking', tidy: 'tidying up', permission: 'need permission!', input: 'waiting for you!', done: 'done', coffee: 'having coffee', rest: 'resting',
        run_wait: 'waiting for a run', other_wait: 'on the phone', away: 'heading home', meet: 'team call', lounge: 'warming by the fire', water: 'watering plants',
        cooler: 'having water', book: 'browsing a book', print: 'picking up prints', fridge: 'looking for a snack', sink: 'washing a mug', chat: 'chatting by the window' },
      live3: { edit: 'edits code', run: 'in the terminal', browser: 'in the browser', web: 'searches the web', read: 'reads', agent: 'calls helpers', ask: 'asks', other: 'works' },
      idle: { coffee: ['having coffee', 'waiting for the brew', 'pouring coffee'], table: ['having coffee', 'having lunch', 'waiting for the kettle'],
        chat: ['chatting by the window', 'talking weather', 'laughing by the window'], water: ['watering plants', 'checking the ficus'], cooler: ['having water', 'filling a cup'],
        book: ['browsing a book', 'looking for a book'], print: ['picking up prints', 'waiting for the printer'], fridge: ['looking for a snack', 'grabbing a yogurt'],
        sink: ['washing a mug', 'rinsing a cup'], lounge: ['warming by the fire', 'resting in an armchair', 'watching the fire'] },
      phrases: {
        arrive: ['Hi, I am here.', 'In, getting started.', 'Here, starting now.'],
        edit: ['Editing code.', 'Making changes.', 'Rewriting a piece of code.', 'In the editor.'],
        run: ['Running commands.', 'Watching what the terminal says.', 'Running things in the terminal.'],
        read: ['Reading up.', 'Going through the files.', 'Reading closely.'], browser: ['Looking in the browser.', 'Checking a page.'],
        web: ['Searching the web.', 'Checking what the web says.'], agent: ['Called in helpers.', 'Handing work to helpers.'],
        ask: ['Want to check something.', 'Putting a question together.'], other: ['Working.', 'Busy.', 'Carrying on.'],
        think: ['Thinking.', 'One moment, thinking.', 'Working out the best way.'],
        waitYou: ['I need your answer.', 'Waiting for you.', 'Come over, I have a question.'], waitPerm: ['I need your permission.', 'Waiting for permission to go on.'],
        done: ['Done!', 'Finished.', 'Done, have a look.'], left: ['Heading off. See you!', 'That is it for today.'],
        waitOthers: ['Waiting for others to answer.', 'Waiting on a reply.'], waitRun: ['Waiting for the run.', 'The run is going, waiting.'],
        rests: ['Resting.', 'Taking a break.'], newMap: ['Updated my line on the map.', 'New line on the map.'],
        tidy: ['Tidying up my notes.', 'Compacting my context, one moment.', 'Sorting the papers on my desk.'] },
      nick: ['Raccoon', 'Fox', 'Owl', 'Hedgehog', 'Whale', 'Beaver', 'Panda', 'Badger', 'Lynx', 'Otter', 'Squirrel', 'Hamster', 'Falcon', 'Seal', 'Penguin', 'Moose', 'Hare', 'Cat', 'Bear', 'Thrush'],
      ui: { recent: 'RECENT', quiet: 'the office is quiet', quietFeed: 'nothing yet', justNow: 'now', minAgo: ' min ago', hAgo: ' h ago', dAgo: ' d ago', min: ' min', h: ' h', d: ' d',
        zoom: 'zoom ', whole: 'whole office', uiSize: 'UI ×',
        online: 'online', down: 'offline', silent: 'silent', nodata: 'no data',
        arrive: 'came in', left: 'went home', done: 'finished', waitYou: 'waits for you', waitPerm: 'needs permission', waitOthers: 'waits for others', waitRun: 'waits for a run',
        newMap: 'new line on the map', step: 'new step', works: 'working', rests: 'resting', tidy: 'compacts its context', helper: 'helper', waitsBanner: ' waits for you', since: 'since ',
        wireTitle: 'WHAT LEFT THE MACHINES', wireDg: ['datagram', 'datagrams'], wireFor: 'in ', wireRefused: 'refused ', wireNone: 'nothing has come in yet',
        wireToday: 'TODAY', wireSess: ['session', 'sessions'], wireTools: ['tool call', 'tool calls'],
        wireWaited: 'waited for you ', wireTimes: ['time', 'times'], wireMedian: 'median ', wireSec: ' s', wireCompact: ['compaction', 'compactions'], wireDelivery: 'delivery ',
        wireFields: 'fields: v t host sid proj ev kind wait', wireNever: 'never: tool input, commands, paths, prompts, output', wireOn: 'wire: shown', wireOff: 'wire: hidden',
        themes: { cozy: 'Cozy office', neon: 'Neon night', mainframe: 'Mainframe hall', cubicles: 'Cubicles', travel: 'Time travel' }, travelOff: 'Time travel: off',
        eras: { mainframe: 'The 1970s', cubicles: 'The 1990s', cozy: 'Today', neon: 'Tomorrow' },
        terms: { 'Сервер': 'Server', 'Сервер в DMZ': 'Server in DMZ', 'GPU-станция': 'GPU station', 'Серверная': 'Server room', 'Личное': 'Personal' } },
      hud: { brand: 'OFFICE', title: 'Office', work: ['working', 'working'], wait: ['waits for you', 'wait for you'], idle: ['resting', 'resting'],
        live: 'live', noLink: 'no link to the service', silentSvc: 'the service is silent', connecting: 'connecting', loading: 'loading the office…', demo: 'demo',
        eraTag: { mainframe: 'Mainframe', cubicles: 'Cubicles', cozy: 'Today', neon: 'Neon' }, menu: 'menu', zoomOut: 'zoom out (−, wheel)', zoomIn: 'zoom in (+, wheel)', uiSmaller: 'smaller UI ([)', uiBigger: 'bigger UI (])',
        langBtn: 'EN', langTip: 'language: English, next {next} (L)', full: 'full screen (F)', fullExit: 'leave full screen (F, Esc)',
        musicOn: 'play music (M)', musicOff: 'stop music (M)', quieter: 'quieter', louder: 'louder', music: 'music', musicOffWord: 'off', tapToPlay: 'press any key', tapScreen: 'tap the screen', wireTip: 'what left the machines (I)', voiceOn: 'voices on (V)', voiceOff: 'voices off (V)', voiceQuieter: 'voices quieter (↓, 2)', voiceLouder: 'voices louder (↑, 8)', voices: 'voices', noVoice: 'no voices on this device',
        travelTip: 'eras change by themselves (Shift+T)', themeTip: 'theme and era (T)', lockTitle: 'OFFICE', lockHint: 'Password', lockBtn: 'sign in', lockWrong: 'wrong password', lockMany: 'too many tries, wait a couple of minutes', lockNet: 'no link to the service' } },
    // more languages for the screen; the voices stay English and Russian, so these screens are read aloud in English.
    // Anything a table leaves out shows in English (withEn).
    es: { name: 'Español',
      zones: { hub: 'Sede', flagship: 'Insignia', fleet: 'Flota', upstream: 'Upstream', programs: 'Programas', content: 'Web y posts', career: 'Currículum', personal: 'Personal',
        servers: 'Sala de servidores', kitchen: 'Cocina', lounge: 'Salón', meeting: 'Sala de reuniones' },
      live: { edit: 'editando código', run: 'en la terminal', browser: 'en el navegador', web: 'buscando en la web', read: 'leyendo', agent: 'llamando ayudantes', ask: 'preguntando',
        other: 'trabajando', think: 'pensando', tidy: 'ordenando', permission: '¡necesito permiso!', input: '¡te espero!', done: 'listo', coffee: 'tomando café', rest: 'descansando',
        run_wait: 'esperando una ejecución', other_wait: 'al teléfono', away: 'se va a casa', meet: 'llamada de equipo', lounge: 'junto al fuego', water: 'regando plantas',
        cooler: 'tomando agua', book: 'hojeando un libro', print: 'recogiendo copias', fridge: 'buscando algo de comer', sink: 'lavando una taza', chat: 'charlando junto a la ventana' },
      live3: { edit: 'edita código', run: 'en la terminal', browser: 'en el navegador', web: 'busca en la web', read: 'lee', agent: 'llama ayudantes', ask: 'pregunta', other: 'trabaja' },
      idle: { coffee: ['tomando café', 'esperando el café'], table: ['tomando café', 'almorzando'], chat: ['charlando junto a la ventana', 'hablando del tiempo'],
        water: ['regando plantas', 'mirando el ficus'], cooler: ['tomando agua', 'llenando un vaso'], book: ['hojeando un libro', 'buscando un libro'],
        print: ['recogiendo copias', 'esperando a la impresora'], fridge: ['buscando algo de comer', 'sacando un yogur'], sink: ['lavando una taza', 'enjuagando un vaso'],
        lounge: ['junto al fuego', 'descansando en un sillón', 'mirando el fuego'] },
      phrases: { arrive: ['Hola, ya estoy.', 'Llegué, empiezo.'], edit: ['Editando código.', 'Haciendo cambios.'], run: ['Ejecutando comandos.', 'Mirando qué dice la terminal.'],
        read: ['Leyendo.', 'Revisando los archivos.'], browser: ['Mirando en el navegador.', 'Revisando una página.'], web: ['Buscando en la web.'],
        agent: ['Llamé a unos ayudantes.', 'Reparto trabajo a los ayudantes.'], ask: ['Quiero comprobar algo.', 'Preparo una pregunta.'], other: ['Trabajando.', 'Sigo con ello.'],
        think: ['Pensando.', 'Un momento, lo pienso.'], waitYou: ['Necesito tu respuesta.', 'Te espero.'], waitPerm: ['Necesito tu permiso.', 'Espero permiso para seguir.'],
        done: ['¡Listo!', 'Terminado, échale un vistazo.'], left: ['Me voy. ¡Hasta luego!', 'Por hoy, eso es todo.'], waitOthers: ['Espero la respuesta de otros.'],
        waitRun: ['Espero la ejecución.'], rests: ['Descansando.', 'Tomo un respiro.'], newMap: ['Actualicé mi línea en el mapa.'], tidy: ['Ordenando mis notas.', 'Compacto mi contexto, un momento.'] },
      nick: ['Mapache', 'Zorro', 'Búho', 'Erizo', 'Ballena', 'Castor', 'Panda', 'Tejón', 'Lince', 'Nutria', 'Ardilla', 'Hámster', 'Halcón', 'Foca', 'Pingüino', 'Alce', 'Liebre', 'Gato', 'Oso', 'Zorzal'],
      ui: { recent: 'RECIENTE', quiet: 'la oficina está tranquila', quietFeed: 'nada todavía', justNow: 'ahora', agoPre: 'hace ', minAgo: ' min', hAgo: ' h', dAgo: ' d', min: ' min', h: ' h', d: ' d',
        zoom: 'zoom ', whole: 'toda la oficina', uiSize: 'interfaz ×', online: 'en línea', down: 'sin conexión', silent: 'en silencio', nodata: 'sin datos',
        arrive: 'llegó', left: 'se fue a casa', done: 'terminó', waitYou: 'te espera', waitPerm: 'necesita permiso', waitOthers: 'espera a otros', waitRun: 'espera una ejecución',
        newMap: 'línea nueva en el mapa', step: 'paso nuevo', works: 'trabajando', rests: 'descansando', tidy: 'compacta su contexto', helper: 'ayudante', waitsBanner: ' te espera', since: 'desde el ',
        datePat: '{d} {M}', mon: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'], thou: '.',
        wireTitle: 'LO QUE SALIÓ DE LAS MÁQUINAS', wireDg: ['datagrama', 'datagramas'], wireFor: 'en ', wireRefused: 'rechazados ', wireNone: 'todavía no llegó nada',
        wireToday: 'HOY', wireSess: ['sesión', 'sesiones'], wireTools: ['llamada a herramienta', 'llamadas a herramientas'], wireWaited: 'te esperaron ', wireTimes: ['vez', 'veces'],
        wireMedian: 'mediana ', wireSec: ' s', wireCompact: ['compactación', 'compactaciones'], wireDelivery: 'entrega ',
        wireFields: 'campos: v t host sid proj ev kind wait', wireNever: 'nunca: entrada de herramientas, comandos, rutas, prompts, salida', wireOn: 'cable: visible', wireOff: 'cable: oculto',
        themes: { cozy: 'Oficina acogedora', neon: 'Noche de neón', mainframe: 'Sala del mainframe', cubicles: 'Cubículos', travel: 'Viaje en el tiempo' }, travelOff: 'Viaje en el tiempo: apagado',
        eras: { mainframe: 'Los años 70', cubicles: 'Los años 90', cozy: 'Hoy', neon: 'Mañana' } },
      hud: { brand: 'OFICINA', title: 'Oficina', work: ['trabaja', 'trabajan'], wait: ['te espera', 'te esperan'], idle: ['descansa', 'descansan'],
        live: 'en vivo', noLink: 'sin conexión con el servicio', silentSvc: 'el servicio no responde', connecting: 'conectando', loading: 'cargando la oficina…', demo: 'demo',
        eraTag: { mainframe: 'Mainframe', cubicles: 'Cubículos', cozy: 'Hoy', neon: 'Neón' }, menu: 'menú', zoomOut: 'alejar (−, rueda)', zoomIn: 'acercar (+, rueda)', uiSmaller: 'interfaz más pequeña ([)', uiBigger: 'interfaz más grande (])',
        langBtn: 'ES', langTip: 'idioma: español, siguiente {next} (L)', full: 'pantalla completa (F)', fullExit: 'salir de pantalla completa (F, Esc)',
        musicOn: 'poner música (M)', musicOff: 'quitar música (M)', quieter: 'más bajo', louder: 'más alto', music: 'música', musicOffWord: 'no', tapToPlay: 'pulsa cualquier tecla', tapScreen: 'toca la pantalla',
        wireTip: 'lo que salió de las máquinas (I)', voiceOn: 'activar voces (V)', voiceOff: 'desactivar voces (V)', voiceQuieter: 'voces más bajo (↓, 2)', voiceLouder: 'voces más alto (↑, 8)', voices: 'voces', noVoice: 'no hay voces en este dispositivo',
        travelTip: 'las épocas cambian solas (Mayús+T)', themeTip: 'tema y época (T)', lockTitle: 'OFICINA', lockHint: 'Contraseña', lockBtn: 'entrar', lockWrong: 'contraseña incorrecta', lockMany: 'demasiados intentos, espera un par de minutos', lockNet: 'sin conexión con el servicio' } },
    de: { name: 'Deutsch',
      zones: { hub: 'Zentrale', flagship: 'Flaggschiff', fleet: 'Flotte', upstream: 'Upstream', programs: 'Programme', content: 'Website & Posts', career: 'Lebenslauf', personal: 'Privat',
        servers: 'Serverraum', kitchen: 'Küche', lounge: 'Lounge', meeting: 'Besprechungsraum' },
      live: { edit: 'schreibt Code', run: 'im Terminal', browser: 'im Browser', web: 'sucht im Netz', read: 'liest', agent: 'ruft Helfer', ask: 'fragt',
        other: 'arbeitet', think: 'denkt nach', tidy: 'räumt auf', permission: 'brauche Erlaubnis!', input: 'warte auf dich!', done: 'fertig', coffee: 'trinkt Kaffee', rest: 'macht Pause',
        run_wait: 'wartet auf einen Lauf', other_wait: 'am Telefon', away: 'geht nach Hause', meet: 'Teamcall', lounge: 'wärmt sich am Feuer', water: 'gießt Pflanzen',
        cooler: 'trinkt Wasser', book: 'blättert in einem Buch', print: 'holt Ausdrucke', fridge: 'sucht einen Snack', sink: 'spült eine Tasse', chat: 'plaudert am Fenster' },
      live3: { edit: 'schreibt Code', run: 'im Terminal', browser: 'im Browser', web: 'sucht im Netz', read: 'liest', agent: 'ruft Helfer', ask: 'fragt', other: 'arbeitet' },
      idle: { coffee: ['trinkt Kaffee', 'wartet auf den Kaffee'], table: ['trinkt Kaffee', 'isst zu Mittag'], chat: ['plaudert am Fenster', 'redet übers Wetter'],
        water: ['gießt Pflanzen', 'schaut nach dem Ficus'], cooler: ['trinkt Wasser', 'füllt einen Becher'], book: ['blättert in einem Buch', 'sucht ein Buch'],
        print: ['holt Ausdrucke', 'wartet auf den Drucker'], fridge: ['sucht einen Snack', 'nimmt einen Joghurt'], sink: ['spült eine Tasse', 'spült einen Becher'],
        lounge: ['wärmt sich am Feuer', 'ruht im Sessel', 'schaut ins Feuer'] },
      phrases: { arrive: ['Hallo, ich bin da.', 'Da, ich fange an.'], edit: ['Schreibe Code.', 'Mache Änderungen.'], run: ['Führe Befehle aus.', 'Schaue, was das Terminal sagt.'],
        read: ['Lese mich ein.', 'Gehe die Dateien durch.'], browser: ['Schaue im Browser nach.', 'Prüfe eine Seite.'], web: ['Suche im Netz.'],
        agent: ['Habe Helfer gerufen.', 'Gebe Arbeit an Helfer ab.'], ask: ['Will etwas prüfen.', 'Stelle eine Frage zusammen.'], other: ['Arbeite.', 'Mache weiter.'],
        think: ['Denke nach.', 'Moment, ich überlege.'], waitYou: ['Ich brauche deine Antwort.', 'Warte auf dich.'], waitPerm: ['Ich brauche deine Erlaubnis.', 'Warte auf die Erlaubnis.'],
        done: ['Fertig!', 'Erledigt, schau es dir an.'], left: ['Ich gehe. Bis dann!', 'Das war es für heute.'], waitOthers: ['Warte auf die Antwort der anderen.'],
        waitRun: ['Warte auf den Lauf.'], rests: ['Mache Pause.', 'Kurze Pause.'], newMap: ['Meine Zeile auf der Karte ist neu.'], tidy: ['Räume meine Notizen auf.', 'Verdichte meinen Kontext, einen Moment.'] },
      nick: ['Waschbär', 'Fuchs', 'Eule', 'Igel', 'Wal', 'Biber', 'Panda', 'Dachs', 'Luchs', 'Otter', 'Eichhörnchen', 'Hamster', 'Falke', 'Robbe', 'Pinguin', 'Elch', 'Hase', 'Katze', 'Bär', 'Drossel'],
      ui: { recent: 'NEU', quiet: 'im Büro ist es still', quietFeed: 'noch nichts', justNow: 'jetzt', agoPre: 'vor ', minAgo: ' Min.', hAgo: ' Std.', dAgo: ' T.', min: ' Min.', h: ' Std.', d: ' T.',
        zoom: 'Zoom ', whole: 'ganzes Büro', uiSize: 'Oberfläche ×', online: 'online', down: 'offline', silent: 'still', nodata: 'keine Daten',
        arrive: 'kam ins Büro', left: 'ging nach Hause', done: 'fertig', waitYou: 'wartet auf dich', waitPerm: 'braucht Erlaubnis', waitOthers: 'wartet auf andere', waitRun: 'wartet auf einen Lauf',
        newMap: 'neue Zeile auf der Karte', step: 'neuer Schritt', works: 'arbeitet', rests: 'macht Pause', tidy: 'verdichtet den Kontext', helper: 'Helfer', waitsBanner: ' wartet auf dich', since: 'seit ',
        datePat: '{d}. {M}', mon: ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.'], thou: '.',
        wireTitle: 'WAS DIE RECHNER VERLIESS', wireDg: ['Datagramm', 'Datagramme'], wireFor: 'in ', wireRefused: 'abgelehnt ', wireNone: 'noch nichts angekommen',
        wireToday: 'HEUTE', wireSess: ['Sitzung', 'Sitzungen'], wireTools: ['Werkzeugaufruf', 'Werkzeugaufrufe'], wireWaited: 'auf dich gewartet ', wireTimes: ['Mal', 'Mal'],
        wireMedian: 'Median ', wireSec: ' s', wireCompact: ['Verdichtung', 'Verdichtungen'], wireDelivery: 'Zustellung ',
        wireFields: 'Felder: v t host sid proj ev kind wait', wireNever: 'nie: Werkzeugeingaben, Befehle, Pfade, Prompts, Ausgaben', wireOn: 'Leitung: sichtbar', wireOff: 'Leitung: verborgen',
        themes: { cozy: 'Gemütliches Büro', neon: 'Neonnacht', mainframe: 'Großrechnersaal', cubicles: 'Großraumboxen', travel: 'Zeitreise' }, travelOff: 'Zeitreise: aus',
        eras: { mainframe: 'Die 1970er', cubicles: 'Die 1990er', cozy: 'Heute', neon: 'Morgen' } },
      hud: { brand: 'BÜRO', title: 'Büro', work: ['arbeitet', 'arbeiten'], wait: ['wartet auf dich', 'warten auf dich'], idle: ['macht Pause', 'machen Pause'],
        live: 'live', noLink: 'keine Verbindung zum Dienst', silentSvc: 'der Dienst schweigt', connecting: 'verbinde', loading: 'lade das Büro…', demo: 'Demo',
        eraTag: { mainframe: 'Großrechner', cubicles: 'Boxen', cozy: 'Heute', neon: 'Neon' }, menu: 'Menü', zoomOut: 'verkleinern (−, Rad)', zoomIn: 'vergrößern (+, Rad)', uiSmaller: 'Oberfläche kleiner ([)', uiBigger: 'Oberfläche größer (])',
        langBtn: 'DE', langTip: 'Sprache: Deutsch, als Nächstes {next} (L)', full: 'Vollbild (F)', fullExit: 'Vollbild verlassen (F, Esc)',
        musicOn: 'Musik an (M)', musicOff: 'Musik aus (M)', quieter: 'leiser', louder: 'lauter', music: 'Musik', musicOffWord: 'aus', tapToPlay: 'eine Taste drücken', tapScreen: 'Bildschirm antippen',
        wireTip: 'was die Rechner verließ (I)', voiceOn: 'Stimmen an (V)', voiceOff: 'Stimmen aus (V)', voiceQuieter: 'Stimmen leiser (↓, 2)', voiceLouder: 'Stimmen lauter (↑, 8)', voices: 'Stimmen', noVoice: 'keine Stimmen auf diesem Gerät',
        travelTip: 'Epochen wechseln von selbst (Umschalt+T)', themeTip: 'Thema und Epoche (T)', lockTitle: 'BÜRO', lockHint: 'Passwort', lockBtn: 'anmelden', lockWrong: 'falsches Passwort', lockMany: 'zu viele Versuche, warte ein paar Minuten', lockNet: 'keine Verbindung zum Dienst' } },
    fr: { name: 'Français',
      zones: { hub: 'Siège', flagship: 'Projet phare', fleet: 'Flotte', upstream: 'Upstream', programs: 'Programmes', content: 'Site et articles', career: 'CV', personal: 'Perso',
        servers: 'Salle des serveurs', kitchen: 'Cuisine', lounge: 'Salon', meeting: 'Salle de réunion' },
      live: { edit: 'écrit du code', run: 'dans le terminal', browser: 'dans le navigateur', web: 'cherche sur le web', read: 'lit', agent: 'appelle des aides', ask: 'pose une question',
        other: 'travaille', think: 'réfléchit', tidy: 'range', permission: 'besoin d’accord !', input: 'je t’attends !', done: 'fini', coffee: 'prend un café', rest: 'se repose',
        run_wait: 'attend une exécution', other_wait: 'au téléphone', away: 'rentre chez soi', meet: 'appel d’équipe', lounge: 'au coin du feu', water: 'arrose les plantes',
        cooler: 'boit de l’eau', book: 'feuillette un livre', print: 'récupère des impressions', fridge: 'cherche un en-cas', sink: 'lave une tasse', chat: 'discute à la fenêtre' },
      live3: { edit: 'écrit du code', run: 'dans le terminal', browser: 'dans le navigateur', web: 'cherche sur le web', read: 'lit', agent: 'appelle des aides', ask: 'demande', other: 'travaille' },
      idle: { coffee: ['prend un café', 'attend le café'], table: ['prend un café', 'déjeune'], chat: ['discute à la fenêtre', 'parle de la météo'],
        water: ['arrose les plantes', 'vérifie le ficus'], cooler: ['boit de l’eau', 'remplit un gobelet'], book: ['feuillette un livre', 'cherche un livre'],
        print: ['récupère des impressions', 'attend l’imprimante'], fridge: ['cherche un en-cas', 'prend un yaourt'], sink: ['lave une tasse', 'rince un mug'],
        lounge: ['au coin du feu', 'se repose dans un fauteuil', 'regarde le feu'] },
      phrases: { arrive: ['Salut, je suis là.', 'Arrivé, je commence.'], edit: ['J’écris du code.', 'Je fais des modifications.'], run: ['Je lance des commandes.', 'Je regarde ce que dit le terminal.'],
        read: ['Je lis.', 'Je parcours les fichiers.'], browser: ['Je regarde dans le navigateur.', 'Je vérifie une page.'], web: ['Je cherche sur le web.'],
        agent: ['J’ai appelé des aides.', 'Je confie du travail aux aides.'], ask: ['Je veux vérifier quelque chose.', 'Je prépare une question.'], other: ['Je travaille.', 'Je continue.'],
        think: ['Je réfléchis.', 'Un instant, je réfléchis.'], waitYou: ['J’ai besoin de ta réponse.', 'Je t’attends.'], waitPerm: ['J’ai besoin de ton accord.', 'J’attends l’accord pour continuer.'],
        done: ['Fini !', 'Terminé, jette un œil.'], left: ['J’y vais. À plus !', 'C’est tout pour aujourd’hui.'], waitOthers: ['J’attends la réponse des autres.'],
        waitRun: ['J’attends l’exécution.'], rests: ['Je me repose.', 'Petite pause.'], newMap: ['Ma ligne sur la carte est à jour.'], tidy: ['Je range mes notes.', 'Je compacte mon contexte, un instant.'] },
      nick: ['Raton', 'Renard', 'Hibou', 'Hérisson', 'Baleine', 'Castor', 'Panda', 'Blaireau', 'Lynx', 'Loutre', 'Écureuil', 'Hamster', 'Faucon', 'Phoque', 'Manchot', 'Élan', 'Lièvre', 'Chat', 'Ours', 'Grive'],
      ui: { recent: 'RÉCENT', quiet: 'le bureau est calme', quietFeed: 'rien pour l’instant', justNow: 'maintenant', agoPre: 'il y a ', minAgo: ' min', hAgo: ' h', dAgo: ' j', min: ' min', h: ' h', d: ' j',
        zoom: 'zoom ', whole: 'tout le bureau', uiSize: 'interface ×', online: 'en ligne', down: 'hors ligne', silent: 'muet', nodata: 'pas de données',
        arrive: 'est arrivé', left: 'est rentré', done: 'a fini', waitYou: 't’attend', waitPerm: 'attend ton accord', waitOthers: 'attend les autres', waitRun: 'attend une exécution',
        newMap: 'nouvelle ligne sur la carte', step: 'nouvelle étape', works: 'au travail', rests: 'en pause', tidy: 'compacte son contexte', helper: 'aide', waitsBanner: ' t’attend', since: 'depuis le ',
        datePat: '{d} {M}', mon: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'], thou: ' ',
        wireTitle: 'CE QUI A QUITTÉ LES MACHINES', wireDg: ['datagramme', 'datagrammes'], wireFor: 'en ', wireRefused: 'refusés ', wireNone: 'rien n’est encore arrivé',
        wireToday: 'AUJOURD’HUI', wireSess: ['session', 'sessions'], wireTools: ['appel d’outil', 'appels d’outils'], wireWaited: 'on t’a attendu ', wireTimes: ['fois', 'fois'],
        wireMedian: 'médiane ', wireSec: ' s', wireCompact: ['compaction', 'compactions'], wireDelivery: 'livraison ',
        wireFields: 'champs : v t host sid proj ev kind wait', wireNever: 'jamais : entrées d’outils, commandes, chemins, prompts, sorties', wireOn: 'fil : visible', wireOff: 'fil : masqué',
        themes: { cozy: 'Bureau douillet', neon: 'Nuit néon', mainframe: 'Salle du mainframe', cubicles: 'Open space à box', travel: 'Voyage dans le temps' }, travelOff: 'Voyage dans le temps : arrêté',
        eras: { mainframe: 'Les années 1970', cubicles: 'Les années 1990', cozy: 'Aujourd’hui', neon: 'Demain' } },
      hud: { brand: 'BUREAU', title: 'Bureau', work: ['travaille', 'travaillent'], wait: ['t’attend', 't’attendent'], idle: ['se repose', 'se reposent'],
        live: 'en direct', noLink: 'pas de lien avec le service', silentSvc: 'le service se tait', connecting: 'connexion', loading: 'chargement du bureau…', demo: 'démo',
        eraTag: { mainframe: 'Mainframe', cubicles: 'Open space', cozy: 'Aujourd’hui', neon: 'Néon' }, menu: 'menu', zoomOut: 'dézoomer (−, molette)', zoomIn: 'zoomer (+, molette)', uiSmaller: 'interface plus petite ([)', uiBigger: 'interface plus grande (])',
        langBtn: 'FR', langTip: 'langue : français, ensuite {next} (L)', full: 'plein écran (F)', fullExit: 'quitter le plein écran (F, Échap)',
        musicOn: 'mettre la musique (M)', musicOff: 'couper la musique (M)', quieter: 'moins fort', louder: 'plus fort', music: 'musique', musicOffWord: 'non', tapToPlay: 'appuie sur une touche', tapScreen: 'touche l’écran',
        wireTip: 'ce qui a quitté les machines (I)', voiceOn: 'voix activées (V)', voiceOff: 'voix coupées (V)', voiceQuieter: 'voix moins fort (↓, 2)', voiceLouder: 'voix plus fort (↑, 8)', voices: 'voix', noVoice: 'aucune voix sur cet appareil',
        travelTip: 'les époques changent d’elles-mêmes (Maj+T)', themeTip: 'thème et époque (T)', lockTitle: 'BUREAU', lockHint: 'Mot de passe', lockBtn: 'entrer', lockWrong: 'mot de passe incorrect', lockMany: 'trop d’essais, attends quelques minutes', lockNet: 'pas de lien avec le service' } },
    'pt-BR': { name: 'Português (Brasil)',
      zones: { hub: 'Sede', flagship: 'Carro-chefe', fleet: 'Frota', upstream: 'Upstream', programs: 'Programas', content: 'Site e posts', career: 'Currículo', personal: 'Pessoal',
        servers: 'Sala de servidores', kitchen: 'Cozinha', lounge: 'Lounge', meeting: 'Sala de reunião' },
      live: { edit: 'editando código', run: 'no terminal', browser: 'no navegador', web: 'pesquisando na web', read: 'lendo', agent: 'chamando ajudantes', ask: 'perguntando',
        other: 'trabalhando', think: 'pensando', tidy: 'arrumando', permission: 'preciso de permissão!', input: 'esperando você!', done: 'pronto', coffee: 'tomando café', rest: 'descansando',
        run_wait: 'esperando uma execução', other_wait: 'ao telefone', away: 'indo para casa', meet: 'chamada do time', lounge: 'perto da lareira', water: 'regando plantas',
        cooler: 'tomando água', book: 'folheando um livro', print: 'pegando impressões', fridge: 'procurando um lanche', sink: 'lavando uma caneca', chat: 'conversando na janela' },
      live3: { edit: 'edita código', run: 'no terminal', browser: 'no navegador', web: 'pesquisa na web', read: 'lê', agent: 'chama ajudantes', ask: 'pergunta', other: 'trabalha' },
      idle: { coffee: ['tomando café', 'esperando o café'], table: ['tomando café', 'almoçando'], chat: ['conversando na janela', 'falando do tempo'],
        water: ['regando plantas', 'olhando o ficus'], cooler: ['tomando água', 'enchendo um copo'], book: ['folheando um livro', 'procurando um livro'],
        print: ['pegando impressões', 'esperando a impressora'], fridge: ['procurando um lanche', 'pegando um iogurte'], sink: ['lavando uma caneca', 'enxaguando um copo'],
        lounge: ['perto da lareira', 'descansando na poltrona', 'olhando o fogo'] },
      phrases: { arrive: ['Oi, cheguei.', 'Cheguei, vou começar.'], edit: ['Editando código.', 'Fazendo mudanças.'], run: ['Rodando comandos.', 'Vendo o que o terminal diz.'],
        read: ['Lendo.', 'Passando pelos arquivos.'], browser: ['Olhando no navegador.', 'Conferindo uma página.'], web: ['Pesquisando na web.'],
        agent: ['Chamei ajudantes.', 'Passando trabalho para os ajudantes.'], ask: ['Quero conferir uma coisa.', 'Montando uma pergunta.'], other: ['Trabalhando.', 'Seguindo em frente.'],
        think: ['Pensando.', 'Um momento, pensando.'], waitYou: ['Preciso da sua resposta.', 'Esperando você.'], waitPerm: ['Preciso da sua permissão.', 'Esperando permissão para seguir.'],
        done: ['Pronto!', 'Terminei, dá uma olhada.'], left: ['Vou indo. Até mais!', 'Por hoje é só.'], waitOthers: ['Esperando a resposta dos outros.'],
        waitRun: ['Esperando a execução.'], rests: ['Descansando.', 'Fazendo uma pausa.'], newMap: ['Atualizei minha linha no mapa.'], tidy: ['Arrumando minhas notas.', 'Compactando meu contexto, um momento.'] },
      nick: ['Guaxinim', 'Raposa', 'Coruja', 'Ouriço', 'Baleia', 'Castor', 'Panda', 'Texugo', 'Lince', 'Lontra', 'Esquilo', 'Hamster', 'Falcão', 'Foca', 'Pinguim', 'Alce', 'Lebre', 'Gato', 'Urso', 'Sabiá'],
      ui: { recent: 'RECENTE', quiet: 'o escritório está quieto', quietFeed: 'nada ainda', justNow: 'agora', agoPre: 'há ', minAgo: ' min', hAgo: ' h', dAgo: ' d', min: ' min', h: ' h', d: ' d',
        zoom: 'zoom ', whole: 'escritório inteiro', uiSize: 'interface ×', online: 'online', down: 'offline', silent: 'em silêncio', nodata: 'sem dados',
        arrive: 'chegou', left: 'foi para casa', done: 'terminou', waitYou: 'espera você', waitPerm: 'precisa de permissão', waitOthers: 'espera os outros', waitRun: 'espera uma execução',
        newMap: 'linha nova no mapa', step: 'passo novo', works: 'trabalhando', rests: 'descansando', tidy: 'compacta o contexto', helper: 'ajudante', waitsBanner: ' espera você', since: 'desde ',
        datePat: '{d} {M}', mon: ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'], thou: '.',
        wireTitle: 'O QUE SAIU DAS MÁQUINAS', wireDg: ['datagrama', 'datagramas'], wireFor: 'em ', wireRefused: 'recusados ', wireNone: 'nada chegou ainda',
        wireToday: 'HOJE', wireSess: ['sessão', 'sessões'], wireTools: ['chamada de ferramenta', 'chamadas de ferramentas'], wireWaited: 'esperaram você ', wireTimes: ['vez', 'vezes'],
        wireMedian: 'mediana ', wireSec: ' s', wireCompact: ['compactação', 'compactações'], wireDelivery: 'entrega ',
        wireFields: 'campos: v t host sid proj ev kind wait', wireNever: 'nunca: entrada de ferramentas, comandos, caminhos, prompts, saída', wireOn: 'fio: visível', wireOff: 'fio: oculto',
        themes: { cozy: 'Escritório aconchegante', neon: 'Noite de neon', mainframe: 'Sala do mainframe', cubicles: 'Baias', travel: 'Viagem no tempo' }, travelOff: 'Viagem no tempo: desligada',
        eras: { mainframe: 'Anos 1970', cubicles: 'Anos 1990', cozy: 'Hoje', neon: 'Amanhã' } },
      hud: { brand: 'ESCRITÓRIO', title: 'Escritório', work: ['trabalha', 'trabalham'], wait: ['espera você', 'esperam você'], idle: ['descansa', 'descansam'],
        live: 'ao vivo', noLink: 'sem conexão com o serviço', silentSvc: 'o serviço está mudo', connecting: 'conectando', loading: 'carregando o escritório…', demo: 'demo',
        eraTag: { mainframe: 'Mainframe', cubicles: 'Baias', cozy: 'Hoje', neon: 'Neon' }, menu: 'menu', zoomOut: 'afastar (−, roda)', zoomIn: 'aproximar (+, roda)', uiSmaller: 'interface menor ([)', uiBigger: 'interface maior (])',
        langBtn: 'PT', langTip: 'idioma: português, próximo {next} (L)', full: 'tela cheia (F)', fullExit: 'sair da tela cheia (F, Esc)',
        musicOn: 'tocar música (M)', musicOff: 'parar música (M)', quieter: 'mais baixo', louder: 'mais alto', music: 'música', musicOffWord: 'não', tapToPlay: 'aperte qualquer tecla', tapScreen: 'toque na tela',
        wireTip: 'o que saiu das máquinas (I)', voiceOn: 'ligar vozes (V)', voiceOff: 'desligar vozes (V)', voiceQuieter: 'vozes mais baixo (↓, 2)', voiceLouder: 'vozes mais alto (↑, 8)', voices: 'vozes', noVoice: 'nenhuma voz neste aparelho',
        travelTip: 'as épocas mudam sozinhas (Shift+T)', themeTip: 'tema e época (T)', lockTitle: 'ESCRITÓRIO', lockHint: 'Senha', lockBtn: 'entrar', lockWrong: 'senha errada', lockMany: 'tentativas demais, espere uns minutos', lockNet: 'sem conexão com o serviço' } },
    'zh-CN': { name: '简体中文',
      zones: { hub: '总部', flagship: '旗舰', fleet: '舰队', upstream: '上游', programs: '项目计划', content: '网站和文章', career: '简历', personal: '个人',
        servers: '机房', kitchen: '厨房', lounge: '休息室', meeting: '会议室' },
      live: { edit: '在写代码', run: '在终端里', browser: '在浏览器里', web: '在网上搜索', read: '在阅读', agent: '叫来帮手', ask: '在提问',
        other: '在工作', think: '在思考', tidy: '在整理', permission: '需要许可！', input: '在等你！', done: '完成', coffee: '在喝咖啡', rest: '在休息',
        run_wait: '在等运行结果', other_wait: '在打电话', away: '回家了', meet: '团队通话', lounge: '在炉边取暖', water: '在浇花',
        cooler: '在喝水', book: '在翻书', print: '在取打印件', fridge: '在找零食', sink: '在洗杯子', chat: '在窗边聊天' },
      live3: { edit: '写代码', run: '在终端里', browser: '在浏览器里', web: '在网上搜索', read: '阅读', agent: '叫来帮手', ask: '提问', other: '工作' },
      idle: { coffee: ['在喝咖啡', '在等咖啡'], table: ['在喝咖啡', '在吃午饭'], chat: ['在窗边聊天', '在聊天气'], water: ['在浇花', '在看榕树'],
        cooler: ['在喝水', '在接水'], book: ['在翻书', '在找书'], print: ['在取打印件', '在等打印机'], fridge: ['在找零食', '在拿酸奶'], sink: ['在洗杯子', '在冲杯子'],
        lounge: ['在炉边取暖', '在扶手椅上休息', '在看炉火'] },
      phrases: { arrive: ['你好，我到了。', '到了，开始干活。'], edit: ['在写代码。', '在改东西。'], run: ['在运行命令。', '在看终端的输出。'],
        read: ['在阅读。', '在翻看文件。'], browser: ['在浏览器里看。', '在检查一个页面。'], web: ['在网上搜索。'],
        agent: ['叫来了帮手。', '把活分给帮手。'], ask: ['想确认一件事。', '在整理一个问题。'], other: ['在工作。', '继续干。'],
        think: ['在思考。', '稍等，我想想。'], waitYou: ['需要你的回复。', '在等你。'], waitPerm: ['需要你的许可。', '等许可才能继续。'],
        done: ['完成！', '做好了，你看看。'], left: ['我走了，回头见！', '今天就到这里。'], waitOthers: ['在等其他人回复。'],
        waitRun: ['在等运行结果。'], rests: ['在休息。', '歇一会儿。'], newMap: ['更新了我在地图上的一行。'], tidy: ['在整理笔记。', '在压缩上下文，稍等。'] },
      nick: ['浣熊', '狐狸', '猫头鹰', '刺猬', '鲸鱼', '河狸', '熊猫', '獾', '猞猁', '水獭', '松鼠', '仓鼠', '猎鹰', '海豹', '企鹅', '驼鹿', '野兔', '猫', '熊', '画眉'],
      ui: { recent: '最近', quiet: '办公室很安静', quietFeed: '还没有动静', justNow: '刚刚', minAgo: '分钟前', hAgo: '小时前', dAgo: '天前', min: '分钟', h: '小时', d: '天',
        zoom: '缩放 ', whole: '整个办公室', uiSize: '界面 ×', online: '在线', down: '离线', silent: '无响应', nodata: '无数据',
        arrive: '来上班了', left: '回家了', done: '完成了', waitYou: '在等你', waitPerm: '需要许可', waitOthers: '在等别人', waitRun: '在等运行结果',
        newMap: '地图上有新的一行', step: '新步骤', works: '工作中', rests: '休息中', tidy: '在压缩上下文', helper: '帮手', waitsBanner: ' 在等你', since: '自',
        sinceEnd: '起', datePat: '{m}月{d}日', thou: ',',
        wireTitle: '离开机器的内容', wireDg: ['个数据报'], wireFor: '历时 ', wireRefused: '已拒绝 ', wireNone: '还没有收到任何数据',
        wireToday: '今天', wireSess: ['个会话'], wireTools: ['次工具调用'], wireWaited: '等你 ', wireTimes: ['次'],
        wireMedian: '中位数 ', wireSec: ' 秒', wireCompact: ['次压缩'], wireDelivery: '送达 ',
        wireFields: '字段：v t host sid proj ev kind wait', wireNever: '从不发送：工具输入、命令、路径、提示词、输出', wireOn: '线路：显示', wireOff: '线路：隐藏',
        themes: { cozy: '温馨办公室', neon: '霓虹之夜', mainframe: '大型机机房', cubicles: '格子间', travel: '时光旅行' }, travelOff: '时光旅行：关',
        eras: { mainframe: '1970年代', cubicles: '1990年代', cozy: '今天', neon: '明天' } },
      hud: { brand: '办公室', title: '办公室', work: ['在工作'], wait: ['在等你'], idle: ['在休息'],
        live: '直播中', noLink: '无法连接服务', silentSvc: '服务没有响应', connecting: '连接中', loading: '正在加载办公室…', demo: '演示',
        eraTag: { mainframe: '大型机', cubicles: '格子间', cozy: '今天', neon: '霓虹' }, menu: '菜单', zoomOut: '缩小（−，滚轮）', zoomIn: '放大（+，滚轮）', uiSmaller: '界面变小（[）', uiBigger: '界面变大（]）',
        langBtn: 'ZH', langTip: '语言：简体中文，下一个 {next}（L）', full: '全屏（F）', fullExit: '退出全屏（F，Esc）',
        musicOn: '播放音乐（M）', musicOff: '停止音乐（M）', quieter: '小声', louder: '大声', music: '音乐', musicOffWord: '关', tapToPlay: '按任意键', tapScreen: '点一下屏幕',
        wireTip: '离开机器的内容（I）', voiceOn: '打开语音（V）', voiceOff: '关闭语音（V）', voiceQuieter: '语音小声（↓，2）', voiceLouder: '语音大声（↑，8）', voices: '语音', noVoice: '此设备没有语音',
        travelTip: '时代自动更替（Shift+T）', themeTip: '主题和时代（T）', lockTitle: '办公室', lockHint: '密码', lockBtn: '登录', lockWrong: '密码错误', lockMany: '尝试次数过多，请等几分钟', lockNet: '无法连接服务' } },
    ja: { name: '日本語',
      zones: { hub: '本部', flagship: 'フラッグシップ', fleet: 'フリート', upstream: 'アップストリーム', programs: 'プログラム', content: 'サイトと記事', career: '履歴書', personal: '個人',
        servers: 'サーバールーム', kitchen: 'キッチン', lounge: 'ラウンジ', meeting: '会議室' },
      live: { edit: 'コードを編集中', run: 'ターミナルで作業中', browser: 'ブラウザで作業中', web: 'ウェブを検索中', read: '読んでいる', agent: '助っ人を呼んでいる', ask: '質問中',
        other: '作業中', think: '考え中', tidy: '片づけ中', permission: '許可がほしい！', input: 'あなたを待っています！', done: '完了', coffee: 'コーヒー中', rest: '休憩中',
        run_wait: '実行待ち', other_wait: '電話中', away: '帰宅中', meet: 'チーム通話', lounge: '暖炉で温まっている', water: '植物に水やり中',
        cooler: '水を飲んでいる', book: '本をめくっている', print: '印刷物を取りに', fridge: 'おやつを探している', sink: 'マグを洗っている', chat: '窓辺でおしゃべり' },
      live3: { edit: 'コードを編集', run: 'ターミナル', browser: 'ブラウザ', web: 'ウェブ検索', read: '読む', agent: '助っ人を呼ぶ', ask: '質問', other: '作業' },
      idle: { coffee: ['コーヒー中', 'コーヒー待ち'], table: ['コーヒー中', '昼ごはん中'], chat: ['窓辺でおしゃべり', '天気の話'], water: ['植物に水やり中', 'ゴムの木を見ている'],
        cooler: ['水を飲んでいる', 'コップに水を入れている'], book: ['本をめくっている', '本を探している'], print: ['印刷物を取りに', 'プリンター待ち'],
        fridge: ['おやつを探している', 'ヨーグルトを取っている'], sink: ['マグを洗っている', 'カップをすすいでいる'], lounge: ['暖炉で温まっている', 'ひじ掛け椅子で休憩', '炎を眺めている'] },
      phrases: { arrive: ['こんにちは、来ました。', '到着、始めます。'], edit: ['コードを編集しています。', '変更しています。'], run: ['コマンドを実行しています。', 'ターミナルの出力を見ています。'],
        read: ['読んでいます。', 'ファイルに目を通しています。'], browser: ['ブラウザで見ています。', 'ページを確認しています。'], web: ['ウェブを検索しています。'],
        agent: ['助っ人を呼びました。', '助っ人に仕事を渡しています。'], ask: ['確認したいことがあります。', '質問をまとめています。'], other: ['作業中です。', '続けます。'],
        think: ['考えています。', '少し待って、考えます。'], waitYou: ['返事がほしいです。', 'あなたを待っています。'], waitPerm: ['許可が必要です。', '続けるには許可が必要です。'],
        done: ['完了！', '終わりました、見てください。'], left: ['帰ります。またね！', '今日はここまで。'], waitOthers: ['ほかの人の返事を待っています。'],
        waitRun: ['実行を待っています。'], rests: ['休憩中です。', 'ひと息ついています。'], newMap: ['マップの行を更新しました。'], tidy: ['メモを片づけています。', 'コンテキストを圧縮中、少々お待ちを。'] },
      nick: ['アライグマ', 'キツネ', 'フクロウ', 'ハリネズミ', 'クジラ', 'ビーバー', 'パンダ', 'アナグマ', 'オオヤマネコ', 'カワウソ', 'リス', 'ハムスター', 'ハヤブサ', 'アザラシ', 'ペンギン', 'ヘラジカ', 'ノウサギ', 'ネコ', 'クマ', 'ツグミ'],
      ui: { recent: '最近', quiet: 'オフィスは静か', quietFeed: 'まだ何もない', justNow: '今', minAgo: '分前', hAgo: '時間前', dAgo: '日前', min: '分', h: '時間', d: '日',
        zoom: 'ズーム ', whole: 'オフィス全体', uiSize: 'UI ×', online: 'オンライン', down: 'オフライン', silent: '応答なし', nodata: 'データなし',
        arrive: '出社した', left: '帰宅した', done: '完了した', waitYou: 'あなたを待っている', waitPerm: '許可待ち', waitOthers: 'ほかの人を待っている', waitRun: '実行待ち',
        newMap: 'マップに新しい行', step: '新しいステップ', works: '作業中', rests: '休憩中', tidy: 'コンテキストを圧縮中', helper: '助っ人', waitsBanner: ' があなたを待っています', since: '',
        sinceEnd: 'から', datePat: '{m}月{d}日', thou: ',',
        wireTitle: 'マシンから出たもの', wireDg: ['データグラム'], wireFor: '期間 ', wireRefused: '拒否 ', wireNone: 'まだ何も届いていない',
        wireToday: '今日', wireSess: ['セッション'], wireTools: ['ツール呼び出し'], wireWaited: 'あなたを待った回数 ', wireTimes: ['回'],
        wireMedian: '中央値 ', wireSec: ' 秒', wireCompact: ['回の圧縮'], wireDelivery: '配送 ',
        wireFields: 'フィールド：v t host sid proj ev kind wait', wireNever: '送らないもの：ツール入力、コマンド、パス、プロンプト、出力', wireOn: '回線：表示', wireOff: '回線：非表示',
        themes: { cozy: '居心地のいいオフィス', neon: 'ネオンの夜', mainframe: 'メインフレーム室', cubicles: 'パーティション', travel: 'タイムトラベル' }, travelOff: 'タイムトラベル：オフ',
        eras: { mainframe: '1970年代', cubicles: '1990年代', cozy: '今日', neon: '明日' } },
      hud: { brand: 'オフィス', title: 'オフィス', work: ['作業中'], wait: ['あなたを待っている'], idle: ['休憩中'],
        live: 'ライブ', noLink: 'サービスにつながらない', silentSvc: 'サービスが応答しない', connecting: '接続中', loading: 'オフィスを読み込み中…', demo: 'デモ',
        eraTag: { mainframe: 'メインフレーム', cubicles: 'パーティション', cozy: '今日', neon: 'ネオン' }, menu: 'メニュー', zoomOut: '縮小（−、ホイール）', zoomIn: '拡大（+、ホイール）', uiSmaller: 'UIを小さく（[）', uiBigger: 'UIを大きく（]）',
        langBtn: 'JA', langTip: '言語：日本語、次は {next}（L）', full: '全画面（F）', fullExit: '全画面を終了（F、Esc）',
        musicOn: '音楽をかける（M）', musicOff: '音楽を止める（M）', quieter: '小さく', louder: '大きく', music: '音楽', musicOffWord: 'オフ', tapToPlay: 'どれかキーを押して', tapScreen: '画面をタップ',
        wireTip: 'マシンから出たもの（I）', voiceOn: '声をオン（V）', voiceOff: '声をオフ（V）', voiceQuieter: '声を小さく（↓、2）', voiceLouder: '声を大きく（↑、8）', voices: '声', noVoice: 'この端末には声がない',
        travelTip: '時代がひとりでに移り変わる（Shift+T）', themeTip: 'テーマと時代（T）', lockTitle: 'オフィス', lockHint: 'パスワード', lockBtn: 'ログイン', lockWrong: 'パスワードが違います', lockMany: '試行が多すぎます、数分待ってください', lockNet: 'サービスにつながらない' } },
  };
  let LANG = 'ru';
  let ROOMS = {};                                                           // room titles from the service's config, else the page's own
  function zoneTitle(key) { const r = ROOMS[key]; return (r && (r[LANG] || r.en || r.ru)) || ZONE_TITLES[key] || key; }
  const langHooks = [];
  // the titles a config gives in Russian (server labels, where a session runs): whole titles first, then word by word,
  // and a word nobody listed is spelled in Latin letters, so an English screen shows no Cyrillic in them
  const WORDS_EN = { 'сервер': 'server', 'станция': 'station', 'gpu-станция': 'GPU station', 'в': 'in', 'на': 'on', 'и': 'and', 'дом': 'home', 'дома': 'home',
    'домашний': 'home', 'игры': 'games', 'игр': 'games', 'игровой': 'game', 'медиа': 'media', 'кино': 'movies', 'музыка': 'music', 'фото': 'photos',
    'файлы': 'files', 'бэкапы': 'backups', 'бэкап': 'backup', 'почта': 'mail', 'сеть': 'network', 'шлюз': 'gateway', 'рабочая': 'work', 'станция-gpu': 'GPU station',
    'серверная': 'server room', 'личное': 'personal', 'ноутбук': 'laptop', 'мак': 'Mac', 'основной': 'main', 'резерв': 'standby', 'тест': 'test' };
  const TRANSLIT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
    с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
  function termWord(w) {
    const low = w.toLowerCase(), hit = WORDS_EN[low];
    const out = hit != null ? hit : /[а-яё]/i.test(w) ? low.split('').map((c) => (TRANSLIT[c] != null ? TRANSLIT[c] : c)).join('') : w;
    return w[0] && w[0] !== low[0] && out ? out[0].toUpperCase() + out.slice(1) : out;   // keep a capital letter
  }
  function term(s) {
    if (!s || LANG === 'ru') return s;
    if (U.terms && U.terms[s]) return U.terms[s];
    return String(s).split(' · ').map((part) => (U.terms && U.terms[part]) || part.split(' ').map(termWord).join(' ')).join(' · ');
  }
  function plural(n, f) {
    if (LANG === 'fr') return n < 2 ? f[0] : f[f.length - 1];             // French: 0 and 1 are singular
    if (LANG !== 'ru') return n === 1 ? f[0] : f[f.length - 1];
    const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? f[0] : a >= 2 && a <= 4 && (b < 12 || b > 14) ? f[1] : f[2];
  }
  const VOICED = { ru: 1, en: 1 };                                           // the languages with voices; the others speak English
  const LANG_ALIAS = { pt: 'pt-BR', ptbr: 'pt-BR', zh: 'zh-CN', zhcn: 'zh-CN', cn: 'zh-CN', jp: 'ja' };
  function langCode(v) {                                                    // 'de', 'pt-BR', 'pt', 'zh-cn' -> a table's code, or null
    if (!v) return null;
    const k = String(v).toLowerCase().replace(/[^a-z]/g, ''), hit = Object.keys(I18N).find((c) => c.toLowerCase().replace(/[^a-z]/g, '') === k);
    return hit || LANG_ALIAS[k] || null;
  }
  function withEn(code) {                                                   // a language's table over English: a word it lacks shows in English
    const L = I18N[code], E = I18N.en;
    if (code === 'ru' || code === 'en') return L;
    const o = {}; Object.keys(E).forEach((k) => { o[k] = L[k] == null ? E[k] : Array.isArray(L[k]) ? L[k] : typeof L[k] === 'object' ? Object.assign({}, E[k], L[k]) : L[k]; });
    o.ui = Object.assign({}, E.ui, L.ui, { themes: Object.assign({}, E.ui.themes, L.ui.themes), eras: Object.assign({}, E.ui.eras, L.ui.eras), terms: Object.assign({}, E.ui.terms, L.ui.terms) });
    return o;
  }
  function setLang(code, keep) {                                            // keep: remember the choice in this browser
    code = langCode(code);
    const L = withEn(code || 'ru');
    LANG = code || 'ru';
    Object.assign(ZONE_TITLES, L.zones); Object.assign(LIVE, L.live); Object.assign(LIVE3, L.live3);
    Object.keys(IDLE_LINES).forEach((k) => delete IDLE_LINES[k]); Object.assign(IDLE_LINES, L.idle);
    Object.keys(PHRASES).forEach((k) => delete PHRASES[k]); Object.assign(PHRASES, JSON.parse(JSON.stringify(L.phrases)));
    NICK.splice(0, NICK.length, ...L.nick);
    Object.keys(U).forEach((k) => delete U[k]); Object.assign(U, JSON.parse(JSON.stringify(L.ui)), { terms: L.ui.terms || {} });
    Object.keys(HUD).forEach((k) => delete HUD[k]); Object.assign(HUD, L.hud);
    const codes = Object.keys(I18N); HUD.langTip = String(HUD.langTip).replace('{next}', I18N[codes[(codes.indexOf(LANG) + 1) % codes.length]].name);
    if (keep !== false) { try { localStorage.setItem('office.lang', LANG); } catch (e) { /* a sandboxed page keeps it for the visit */ } }
    if (document.documentElement) document.documentElement.lang = LANG;
    langHooks.forEach((f) => f(LANG));
    return LANG;
  }
  (() => {
    let v = null;
    const q = /[?&]lang=([a-zA-Z]{2}(?:[-_][a-zA-Z]{2})?)\b/.exec(location.search);
    try { if (!q && localStorage.getItem('office.lang.v') !== '2') { localStorage.removeItem('office.lang'); localStorage.setItem('office.lang.v', '2'); } } catch (e) { v = null; }
    if (q) v = q[1]; else { try { v = localStorage.getItem('office.lang'); } catch (e) { v = null; } }
    const pick = langCode(v) || 'en';                                        // English unless this browser chose another
    if (pick !== 'ru') setLang(pick, false); else if (document.documentElement) document.documentElement.lang = 'ru';
  })();
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

  function cut(text, max) {
    if (!text) return '';
    text = String(text).replace(/\s+/g, ' ').trim();
    if (text.length <= max) return text;
    const head = text.slice(0, max + 1);
    const sp = head.lastIndexOf(' ');
    return (sp > max * 0.5 ? head.slice(0, sp) : text.slice(0, max)).replace(/[\s,;:.\-–—]+$/, '') + '…';
  }

  // ---------------------------------------------------------------- layout
  // one office: a floor of team desk pods between two columns of rooms (kitchen over the server room on the left,
  // lounge over the meeting room on the right); the floor grows sideways and in rows of pods with the teams
  function packPods(pods, fw) {
    const rows = [[]]; let x = 1;
    pods.forEach((p) => { if (x > 1 && x + p.w > fw - 1) { rows.push([]); x = 1; } rows[rows.length - 1].push(p); x += p.w + 1; });
    return rows;
  }
  function fitScale(w, h, vw, vh) {
    const fit = Math.min(vw / w, vh / h);
    return fit >= 1 ? Math.floor(fit * 2) / 2 : Math.max(0.3, fit);   // half-pixel steps; a plain fraction on a small window
  }

  function Office(canvas, opts) {
    opts = opts || {};
    const ctx0 = canvas.getContext('2d');
    let ctx = ctx0;                  // the world may be drawn on a whole-number canvas first (see draw)
    let wcv = null, wctx = null;
    const me = this;
    let model = { people: [], servers: [], now: Date.now() };
    const people = new Map();       // id -> person
    const caps = {};                // zone key -> remembered capacity
    let scene = null;               // layout result
    let scale = 1, offX = 0, offY = 0, vw = 0, vh = 0, dpr = 1;
    let running = false, last = 0, raf = 0, first = true, sceneVer = 0;
    const reduce = !!opts.reduceMotion;
    me.stats = { fps: 0, frames: 0 };
    me.clock = () => Date.now();     // the wall clock of the ticks; tests move it
    const waitHooks = [];            // told when a session starts waiting for him (not for the waits already there at load)
    me.onWaitStart = (f) => { waitHooks.push(f); };
    const sayHooks = [];             // told the line of whoever the dialog box turns to, for the voices
    me.onSay = (f) => { sayHooks.push(f); };
    const DONE_MS = 120000;          // the tick over someone who finished stays two minutes, or until their next event
    const bots = [], BOT_MAX = 3;    // a session's helpers (subagents) as little people, three at a desk at most
    let fpsT = 0, fpsN = 0;

    // ----------------------------------------------------------- scene build
    function buildScene() {
      const byZone = {};
      people.forEach((p) => { if (!p.leaving) (byZone[p.zone] = byZone[p.zone] || []).push(p); });
      const keys = ZONE_ORDER.slice();
      Object.keys(byZone).forEach((k) => { if (keys.indexOf(k) < 0) keys.push(k); });
      const pods = [];
      keys.forEach((k) => {
        const n = (byZone[k] || []).length;
        if (!n && !caps[k]) return;
        caps[k] = Math.max(caps[k] || 0, n, 2);
        const desks = Math.ceil(caps[k] / 2);
        pods.push({ key: k, kind: 'desks', desks, cap: desks * 2, w: desks * 3 + 1 });
      });
      const servers = model.servers || [];
      const kr = uiK(3), hud = Math.round(hudH(kr) / dpr);          // the top strip belongs to the counters; the default step's UI, so a zoom never moves a wall
      const dlg = Math.round(bottomH(kr) / dpr);                    // the dialog row below
      const avw = vw / dpr, avh = vh / dpr - hud - dlg;
      // the floor width: the biggest scale first, then the one that fills the screen, while pods still fill their rows
      const widest = Math.max(16, Math.max.apply(null, pods.map((p) => p.w + 2).concat([0])));
      let best = null;
      for (let fw = widest; fw <= widest + 30; fw++) {
        const rows = packPods(pods, fw), nr = Math.max(2, rows.length);
        const ht = 3 + nr * POD_H + 2, wt = LW + RW + fw + 4;        // a walkway in front of the last row
        const fill = pods.reduce((s, p) => s + p.w + 1, 0) / ((fw - 2) * nr);
        if (fw > widest && fill < 0.62) continue;
        const sc = fitScale(wt * T, ht * T, avw, avh), waste = avw * avh - wt * T * sc * ht * T * sc;
        if (!best || sc > best.sc + 1e-9 || (Math.abs(sc - best.sc) < 1e-9 && waste < best.waste)) best = { fw, rows, nr, ht, wt, sc, waste };
      }
      const fw = best.fw, rows = best.rows, nr = best.nr, ht = best.ht, wt = best.wt;
      scale = best.sc;
      const W = wt * T, H = ht * T;
      offX = Math.floor((avw - W * scale) / 2); offY = hud + Math.floor((avh - H * scale) / 2);
      const xL = LW + 1, xF = LW + 2, xR = xF + fw;                 // the two inner wall columns and the first floor column, tiles
      const F = ht - 3, hT = Math.max(6, Math.floor((F - 2) / 2));
      const yWall = (2 + hT) * T, yLow = (4 + hT) * T, yEnd = (ht - 1) * T;   // the inner walls of the side columns, the lower rooms, the bottom wall
      const xl = xL * T + T / 2, xr = xR * T + T / 2;               // centre lines of the inner walls, px
      scene = { w: W, h: H, zones: [], byKey: {}, seats: [], desks: [], racks: [], coffee: [], meet: [], objs: [], wallDeco: [], windows: [],
        rugs: [], floors: [], walls: [], vwalls: [], door: { x: (xF + Math.floor(fw / 2)) * T, y: H - T + 4 }, cat: null, fire: null, fish: null, lamps: [] };
      scene.fitRef = best.sc; scene.fit = fitScale(W, H, avw, vh / dpr - Math.round(hudH(uiK(0)) / dpr) - Math.round(bottomH(uiK(0)) / dpr)); scene.fitOff = { x: offX, y: offY };      // the whole building, for the farthest zoom
      const gw = wt, gh = ht;
      const blocked = new Uint8Array(gw * gh);
      const block = (x, y, w, h) => {
        for (let ty = Math.floor(y / T); ty < Math.ceil((y + h) / T); ty++)
          for (let tx = Math.floor(x / T); tx < Math.ceil((x + w) / T); tx++)
            if (tx >= 0 && ty >= 0 && tx < gw && ty < gh) blocked[ty * gw + tx] = 1;
      };
      const imgW = (k, d) => (ANIM[k] ? ANIM[k][0] : imgs[k] ? imgs[k].width : d), imgH = (k, d) => (imgs[k] ? imgs[k].height : d);
      // a piece standing on the floor: left edge, foot line; it may block the tiles under its footprint
      const put = (img, x, foot, o) => {
        o = o || {};
        const w = imgW(img, 16), h = imgH(img, 16);
        const obj = Object.assign({ img, x: Math.round(x), y: Math.round(foot - h), w, h }, o, { foot: foot + (o.z || 0) });
        scene.objs.push(obj);
        if (o.block) block(obj.x + 2, foot - (o.depth || 12), Math.max(1, w - 4), (o.depth || 12) - 1);
        return obj;
      };
      const spot = (x, y, pose, face, room, dwell) => { const s = { x: Math.round(x), y: Math.round(y), pose, face, room, dwell: dwell || [20000, 40000], taken: null }; scene.coffee.push(s); return s; };
      const cup = (x, top, foot) => put('A_COFFEE', x, top + 14, { anim: 'steam', z: foot - top - 13, phase: (x * 7) % 11 });
      // a low table with a chair on each side: two places to sit sideways
      const pair = (table, cx, foot, room, dwell, depth) => {
        const tw = imgW(table, 22), tx = Math.round(cx - tw / 2), ca = imgW('SIDE_CHAIR_A', 12), cb = imgW('SIDE_CHAIR_B', 12);
        const t = put(table, tx, foot, { block: true, depth: depth || 10 });
        put('SIDE_CHAIR_A', tx - ca + 1, foot - 1, { z: -3 });
        put('SIDE_CHAIR_B', tx + tw - 1, foot - 1, { z: -3 });
        cup(tx + 3, t.y, foot);
        return [spot(tx - ca / 2 + 1, foot - 3, 'sitSide', 'right', room, dwell), spot(tx + tw + cb / 2 - 1, foot - 3, 'sitSide', 'left', room, dwell)];
      };

      // floors, wall faces, the inner walls with their doorways
      scene.floors.push({ key: 'FLOOR', kind: 'work', x: xF * T - 8, y: 2 * T, w: fw * T + 16, h: yEnd - 2 * T },
        { key: 'FLOOR_LOUNGE', kind: 'lounge', x: 0, y: 2 * T, w: xl, h: yWall - 2 * T }, { key: 'FLOOR_SERVER', kind: 'server', x: 0, y: yLow, w: xl, h: yEnd - yLow },
        { key: 'FLOOR_LOUNGE', kind: 'lounge', x: xr, y: 2 * T, w: W - xr, h: yWall - 2 * T }, { key: 'FLOOR_MEET', kind: 'meet', x: xr, y: yLow, w: W - xr, h: yEnd - yLow });
      scene.walls.push({ key: 'WALL_KITCHEN', x: 0, y: 0, w: xl }, { key: 'WALL', x: xl, y: 0, w: xr - xl }, { key: 'WALL_LOUNGE', x: xr, y: 0, w: W - xr },
        { key: 'WALL_SERVER', x: 0, y: yWall, w: xl, cap: true }, { key: 'WALL_MEET', x: xr, y: yWall, w: W - xr, cap: true });
      const kDoor = [4, 5], lDoor = [4, 5], mDoor = [hT + 6, hT + 7];
      scene.vwalls.push({ x: xl, y0: 0, y1: yWall, doors: [kDoor] }, { x: xl, y0: yWall, y1: yEnd, glass: true, doors: [] },
        { x: xr, y0: 0, y1: yWall, doors: [lDoor] }, { x: xr, y0: yWall, y1: yEnd, glass: true, doors: [mDoor] });
      block(0, 0, W, 2 * T); block(0, yWall, xl, 2 * T); block(xr, yWall, W - xr, 2 * T);
      block(0, 0, T, H); block(W - T, 0, T, H); block(0, yEnd, W, T);
      for (let ty = 2; ty < ht - 1; ty++) {
        if (kDoor.indexOf(ty) < 0) blocked[ty * gw + xL] = 1;
        if (lDoor.indexOf(ty) < 0 && mDoor.indexOf(ty) < 0) blocked[ty * gw + xR] = 1;
      }
      const dtx = Math.floor(scene.door.x / T); blocked[(ht - 1) * gw + dtx - 1] = 0; blocked[(ht - 1) * gw + dtx] = 0;
      const kb = 3 * T;                                              // the foot line of everything that stands against the top wall

      // kitchen: fridge, sink, coffee, vending and water along the wall; two little tables
      const kx = T;
      const fridge = put('A_FRIDGE', kx, kb, { block: true, anim: 'fridge' });
      const sink = put('A_SINK', kx + 32, kb, { block: true, anim: 'sink' });
      put('COFFEE_STATION', kx + 66, kb, { block: true });
      put('VENDING', kx + 100, kb, { block: true });
      put('WATER_COOLER', kx + 128, kb, { block: true });
      put('PLANT_3', kx + 146, kb, { block: true });
      scene.wallDeco.push({ img: 'FRAME_1', x: kx + 40, y: 1 });
      fridge.spot = spot(kx + 16, kb + 12, 'fridge', 'up', 'kitchen', [6000, 10000]);
      sink.spot = spot(kx + 48, kb + 12, 'sink', 'up', 'kitchen', [7000, 11000]);
      spot(kx + 78, kb + 12, 'coffee', 'up', 'kitchen', [15000, 30000]);
      spot(kx + 111, kb + 12, 'coffee', 'up', 'kitchen', [10000, 20000]);
      spot(kx + 135, kb + 12, 'cooler', 'up', 'kitchen', [8000, 14000]);
      const kty = Math.min(yWall - 22, 6 * T + 6);
      scene.rugs.push({ x: kx + 14, y: kty - 34, w: LW * T - 28, h: 44, key: 'kitchen' });
      pair('TABLE_S', kx + 44, kty, 'kitchen', [20000, 40000], 16);
      pair('TABLE_S', kx + 112, kty, 'kitchen', [20000, 40000], 16);
      scene.lamps.push({ kind: 'pendant', x: kx + 44, y: kty - 36 }, { kind: 'pendant', x: kx + 112, y: kty - 36 });   // a lamp over each table
      put('LARGE_PLANT', kx + 2, yWall - 1, { block: true });
      scene.lamps.push({ kind: 'floor', x: kx + 150, foot: yWall - 3 }); block(kx + 147, yWall - 7, 6, 4);   // in the corner, clear of the room sign
      scene.zones.push({ key: 'kitchen', kind: 'kitchen', x: T, y: 2 * T, w: LW * T, h: yWall - 2 * T, lx: kx + 22, ly: yWall - 16 });

      // server room behind glass: one rack per server, spare racks to fill the row
      block(T, yLow, LW * T, yEnd - yLow);
      const ns = servers.length, nrk = ns > 1 ? Math.max(ns, (ns - 1) * Math.ceil(5 / (ns - 1)) + 1) : 6, rgap = Math.max(2, Math.floor((LW * T - nrk * 16) / (nrk + 1)));
      const realAt = new Map();                                     // the real racks spread evenly, spares between them
      for (let j = 0; j < ns; j++) realAt.set(ns > 1 ? Math.round(j * (nrk - 1) / (ns - 1)) : 2, j);
      for (let i = 0; i < nrk; i++) {
        const x = kx + rgap + i * (16 + rgap), real = realAt.has(i);
        const o = put('A_SERVER', x, yLow + 18, { anim: 'server', phase: i * 0.37, real });
        if (real) scene.racks.push({ x, y: yLow + 18 - o.h, s: servers[realAt.get(i)], obj: o, labelY: yLow + 22 });
      }
      if (imgs.A_WALL) put('A_WALL', kx + LW * T - 70, yEnd - 4, { block: true, depth: 14, anim: 'wall' });   // a watch desk: its screens go red while a server is down
      if (imgs.A_CAM) put('A_CAM', 6, yLow + 22, { anim: 'loop', fps: 1.2, z: 40 });                       // a camera on the wall, turning slowly
      scene.zones.push({ key: 'servers', kind: 'servers', x: T, y: yLow, w: LW * T, h: yEnd - yLow, lx: kx + 4, ly: yEnd - 15 });

      // lounge: books, a wood stove between two windows, a sofa, a fish tank, armchairs on a rug, a cat
      const lx = (xR + 1) * T;
      put('SHELF_BOOKS', lx + 1, Math.max(kb, imgH('SHELF_BOOKS', 40) + 3), { block: true });
      put('A_FIRE', lx + 64, kb, { block: true, anim: 'loop', fps: 6 });
      scene.fire = { x: lx + 80, y: kb - 12 };
      put('BOOKSHELF', lx + 128, kb, { block: true });
      scene.windows.push({ x: lx + 32 }, { x: lx + 96 });
      put('SOFA_FRONT', lx + 33, kb + 10, { block: true, depth: 14 });
      put('A_FISH', lx + 96, kb + 6, { block: true, anim: 'loop', fps: 4 });
      scene.fish = { x: lx + 112, y: kb - 8 };
      scene.rugs.push({ x: lx + 14, y: 4 * T + 4, w: RW * T - 28, h: Math.max(40, yWall - 4 * T - 10), key: 'lounge' });
      const lty = Math.min(yWall - 20, 6 * T + 4);
      pair('COFFEE_TABLE', lx + 46, lty, 'lounge', [25000, 50000], 8);
      pair('COFFEE_TABLE', lx + 114, lty, 'lounge', [25000, 50000], 8);
      scene.lamps.push({ kind: 'pendant', x: lx + 46, y: lty - 30 }, { kind: 'pendant', x: lx + 114, y: lty - 30 });
      scene.xtree = put('TREE_POT', lx + 1, yWall - 1, { block: true });   // the Christmas tree stands here in season
      put('PALM', lx + RW * T - 33, yWall - 1, { block: true });
      scene.lamps.push({ kind: 'floor', x: lx + 106, foot: yWall - 3 }, { kind: 'floor', x: lx + RW * T - 42, foot: yWall - 3 });
      block(lx + 103, yWall - 7, 6, 4); block(lx + RW * T - 45, yWall - 7, 6, 4);
      scene.cat = { x: lx + 80, y: 4 * T + 22, dir: 1 };             // the set's cat lies and swishes its tail: it lies on the rug by the stove
      scene.zones.push({ key: 'lounge', kind: 'lounge', x: lx, y: 2 * T, w: RW * T, h: yWall - 2 * T, lx: lx + 40, ly: yWall - 16 });

      // meeting room: boards on the wall, a long table with chairs on both sides, plants in the corners
      scene.wallDeco.push({ img: 'WHITEBOARD_2', x: lx + 18, y: yWall + 4 }, { img: 'CERT', x: lx + 72, y: yWall + 8 }, { img: 'BOARD', x: lx + 108, y: yWall + 4 });
      const tvw = imgW('TABLE_V', 22), tvh = imgH('TABLE_V', 41), hB = (yEnd - yLow) / T;
      scene.rugs.push({ x: lx + 22, y: yLow + 4, w: RW * T - 44, h: yEnd - yLow - 10, key: 'meeting' });
      for (let k = 0, n = hB >= 8 ? 2 : 1; k < n; k++) {
        const tx = lx + 80 - Math.round(tvw / 2), foot = yLow + 8 + tvh + k * (tvh - 3);
        put('TABLE_V', tx, foot, { block: true, depth: tvh - 6 });
        for (let j = 0; j < 2; j++) {
          const cy = foot - tvh + 20 + j * 16;
          put('SIDE_CHAIR_A', tx - imgW('SIDE_CHAIR_A', 12) + 1, cy + 1, { z: -3 });
          put('SIDE_CHAIR_B', tx + tvw - 1, cy + 1, { z: -3 });
          scene.meet.push({ x: tx - 5, y: cy - 1, face: 'right', taken: null }, { x: tx + tvw + 5, y: cy - 1, face: 'left', taken: null });
        }
        if (k === 0) cup(tx + 4, foot - tvh, foot);
        scene.lamps.push({ kind: 'pendant', x: tx + Math.round(tvw / 2), y: foot - Math.round(tvh / 2) - 20 });
      }
      put('LARGE_PLANT', lx + 2, yEnd - 1, { block: true });
      scene.lamps.push({ kind: 'floor', x: lx + RW * T - 34, foot: yEnd - 3 }); block(lx + RW * T - 37, yEnd - 7, 6, 4);
      put('PLANT_2', lx + RW * T - 18, yEnd - 1, { block: true });
      scene.zones.push({ key: 'meeting', kind: 'meeting', x: lx, y: yLow, w: RW * T, h: yEnd - yLow, lx: lx + 24, ly: yEnd - 15 });

      // the work floor: windows and pictures on the wall, shelves, a printer, water and plants along it
      const fx = xF * T, fpx = fw * T, seg = 80, nseg = Math.max(1, Math.floor((fpx - 16) / seg));
      const s0 = fx + Math.floor((fpx - nseg * seg) / 2) + 4;
      let clockAt = -1;
      for (let k = 0; k < nseg; k++) if (k % 4 === 1 || k % 4 === 3) { if (clockAt < 0 || Math.abs(k - nseg / 2) < Math.abs(clockAt - nseg / 2)) clockAt = k; }
      for (let k = 0; k < nseg; k++) {
        const x = s0 + k * seg, gx = x + 36;                      // a window 32 px wide, then 44 px of wall
        scene.windows.push({ x });
        if (k === 0) { const c1 = spot(x + 6, kb + 13, 'chat', 'right', 'work', [20000, 40000]), c2 = spot(x + 27, kb + 13, 'chat', 'left', 'work', [20000, 40000]); c1.pair = c2; c2.pair = c1; }
        const kind = k % 4;
        if (k === clockAt) put('A_CLOCK', gx + 14, 2 * T - 2, { anim: 'loop', fps: 3, wall: true });
        if (kind === 0) { put('BOOKSHELF', gx + 6, kb, { block: true }); spot(gx + 22, kb + 12, 'book', 'up', 'work', [8000, 14000]); }
        else if (kind === 1) { if (k !== clockAt) scene.wallDeco.push({ img: 'POPART', x: gx + 10, y: 4 }); put('LARGE_PLANT', gx + 14, kb, { block: true }); spot(gx + 22, kb + 12, 'water', 'up', 'work', [7000, 11000]); }
        else if (kind === 2) { scene.wallDeco.push({ img: 'WHITEBOARD', x: gx + 7, y: 3 }); put('PRINTER', gx + 9, kb, { block: true, anim: 'printer' }); spot(gx + 22, kb + 12, 'print', 'up', 'work', [6000, 10000]); }
        else { if (k !== clockAt) scene.wallDeco.push({ img: 'PICTURE_1', x: gx + 6, y: 6 }, { img: 'MAP', x: gx + 22, y: 6 }); put('WATER_COOLER', gx + 15, kb, { block: true }); spot(gx + 22, kb + 12, 'cooler', 'up', 'work', [7000, 12000]); }
        if (k % 2) put('PLANT_2', x + 8, kb + 2, { block: true });
      }

      // rows of team pods: desks in pairs (one person faces us, the other sits with the back to us), a plant at the end
      const placePod = (pod, px, py) => {
        Object.assign(pod, { x: px, y: py, w: pod.desks * 48 + 16, h: POD_H * T, lx: px - 4, ly: py + POD_H * T - 13 });
        scene.zones.push(pod);
        scene.rugs.push({ x: px - 6, y: py + 3, w: pod.desks * 48 + 24, h: 91, key: pod.key });
        for (let i = 0; i < pod.desks; i++) {
          const dx = px + i * 48, dy = py + 2 * T;
          const d = { x: dx, y: dy, zone: pod.key, i, seats: [] };
          scene.desks.push(d);
          block(dx + 1, dy + 2, 46, 36);
          d.seats[0] = { zone: pod.key, slot: i * 2, x: dx + 24, y: dy + 12, face: 'down', stand: { x: dx + 24, y: dy + 5 }, desk: d, side: 0 };
          d.seats[1] = { zone: pod.key, slot: i * 2 + 1, x: dx + 24, y: dy + 56, face: 'up', stand: { x: dx + 41, y: dy + 61 }, desk: d, side: 1 };
          scene.seats.push(d.seats[0], d.seats[1]);
        }
        put(['LARGE_PLANT', 'PLANT', 'PLANT_3', 'PLANT'][hash(pod.key) % 4], px + pod.desks * 48 + 1, py + 2 * T + 38, { block: true });
      };
      const fillRow = (xs, xe, py, r) => {                          // the rest of a row: a corner to sit, shelves, a printer, plants
        const foot = py + 2 * T + 38;
        let x = xs, n = 0;
        while (xe - x >= 2) {
          const left = xe - x, k = (r + n) % 3;
          if (left >= 6 && k === 0) {
            put('EGG_CHAIR', x * T + 4, foot - 4, { block: true }); put('COFFEE_TABLE', x * T + 23, foot - 2, { block: true, depth: 8 });
            put('EGG_CHAIR', x * T + 48, foot - 4, { block: true }); put('PLANT', x * T + 70, foot, { block: true });
            scene.lamps.push({ kind: 'pendant', x: x * T + 34, y: foot - 32 }); x += 6;
          } else if (left >= 4 && k !== 2) {
            put('BOOKSHELF', x * T + 2, foot - 6, { block: true }); put('LARGE_PLANT', x * T + 38, foot, { block: true });
            spot(x * T + 18, foot + 6, 'book', 'up', 'work', [8000, 14000]); x += 4;
          } else if (left >= 3) {
            put('PRINTER', x * T + 6, foot - 4, { block: true, anim: 'printer' }); put('PLANT_2', x * T + 32, foot, { block: true });
            spot(x * T + 18, foot + 8, 'print', 'up', 'work', [6000, 10000]); x += 3;
          } else { put('PLANT', x * T + 4, foot, { block: true }); x += 2; }
          n++;
        }
      };
      for (let r = 0; r < nr; r++) {
        const py = 3 * T + r * POD_H * T;
        let x = xF + 1;
        (rows[r] || []).forEach((pod) => { const tw = pod.w; placePod(pod, x * T, py); x += tw + 1; });
        fillRow(x, xF + fw - 1, py, r);
      }

      // people take their seats; a pod keeps a person's place while the pod exists
      scene.zones.forEach((z) => {
        if (z.kind !== 'desks') return;
        scene.byKey[z.key] = z;
        const list = (byZone[z.key] || []).slice().sort((x, y) => x.born - y.born);
        const taken = new Set(), need = [];
        list.forEach((p) => { if (p.slot >= 0 && p.slot < z.cap && !taken.has(p.slot)) taken.add(p.slot); else need.push(p); });
        let f = 0;
        need.forEach((p) => { while (taken.has(f)) f++; p.slot = f; taken.add(f); });
        list.forEach((p) => { const s = scene.seats.find((q) => q.zone === z.key && q.slot === p.slot); p.seat = s; p.stand = s.stand; });
      });
      scene.zones.forEach((z) => { scene.byKey[z.key] = z; });
      scene.pigeonWin = scene.windows.length ? hash(String(fw)) % scene.windows.length : -1;
      scene.gw = gw; scene.gh = gh; scene.blocked = blocked;
      scene.ver = ++sceneVer;
      let floorFree = 0, floorAll = 0;                                // the share of bare floor, for the notes and the check
      for (let ty = 2; ty < gh - 1; ty++) for (let tx = 1; tx < gw - 1; tx++) {
        if (tx === xL || tx === xR) continue;
        floorAll++;
        const cx = tx * T + 8, cy = ty * T + 8;
        if (!blocked[ty * gw + tx] && !scene.rugs.some((r) => cx > r.x && cx < r.x + r.w && cy > r.y && cy < r.y + r.h)) floorFree++;
      }
      me.stats.bareFloor = +(floorFree / floorAll).toFixed(2);
      people.forEach((p) => {                                        // the rooms may have moved: take the same spot again
        if (p.coffeeIdx != null && scene.coffee[p.coffeeIdx]) { scene.coffee[p.coffeeIdx].taken = p.id; p.coffee = scene.coffee[p.coffeeIdx]; } else if (p.coffee) { p.coffee = null; p.coffeeIdx = null; }
        if (p.meetIdx != null && scene.meet[p.meetIdx]) { scene.meet[p.meetIdx].taken = p.id; p.meetSeat = scene.meet[p.meetIdx]; } else { p.meetSeat = null; p.meetIdx = null; }
      });
    }

    function tileOf(x, y) { return [Math.max(0, Math.min(scene.gw - 1, Math.floor(x / T))), Math.max(0, Math.min(scene.gh - 1, Math.floor((y - 1) / T)))]; }

    function path(from, to) {
      const gw = scene.gw, gh = scene.gh, bl = scene.blocked;
      const s = tileOf(from.x, from.y), g = tileOf(to.x, to.y);
      const sk = s[1] * gw + s[0], gk = g[1] * gw + g[0];
      const prev = new Int32Array(gw * gh).fill(-2);
      const q = [sk]; prev[sk] = -1;
      for (let qi = 0; qi < q.length; qi++) {
        const c = q[qi];
        if (c === gk) break;
        const cx = c % gw, cy = (c / gw) | 0;
        const nb = [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]];
        for (let n = 0; n < 4; n++) {
          const nx = nb[n][0], ny = nb[n][1];
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const k = ny * gw + nx;
          if (prev[k] !== -2 || (bl[k] && k !== gk)) continue;
          prev[k] = c; q.push(k);
        }
      }
      if (prev[gk] === -2) return [{ x: to.x, y: to.y }];     // no route: slide straight there
      const out = [];
      for (let c = gk; c !== -1; c = prev[c]) out.push({ x: (c % gw) * T + T / 2, y: ((c / gw) | 0) * T + T - 2 });
      out.reverse(); out.shift();
      out.push({ x: to.x, y: to.y });
      return out;
    }

    // ----------------------------------------------------------- people
    function zoneOf(m) { return m.zone || 'personal'; }

    // a stable character per session: with layers (PARTS) its own look from its id; with a premade cast the hashed
    // preference, unless someone in the same room (or the office) already wears it. The nickname of a session without a
    // name is picked the same way among the nicknames, so two in one room do not share one.
    function mix(h) { return mix32(h); }
    function pickFree(p, n, key) {
      const pref = mix(hash(p.id)) % n, used = new Map();
      people.forEach((q) => { if (q !== p && q[key] != null) used.set(q[key], (used.get(q[key]) || 0) + (q.zone === p.zone ? 10 : 1)); });
      let best = pref, score = Infinity;
      for (let k = 0; k < n; k++) { const l = (pref + k) % n, sc = (used.get(l) || 0) * 100 + k; if (sc < score) { best = l; score = sc; } }
      return best;
    }
    function pickLook(p) { return PARTS ? lookFor(p.id) : pickFree(p, A.looks, 'look'); }

    // a session's name and lines come in Russian and English; in English an empty one falls back to Russian
    function localize(p) {
      const en = LANG !== 'ru';
      p.name = (en && p.nameEn) || p.nameRu || ''; p.now = (en && p.nowEn) || p.nowRu || ''; p.note = (en && p.noteEn) || p.noteRu || '';
    }
    langHooks.push(() => { people.forEach(localize); pageCache.clear(); });
    function setModel(m) {
      model = m || model;
      ROOMS = (model && model.rooms) || {};
      if (model && model.theme !== undefined) themeConfig(model.theme);   // the config's default theme (the page alone paints it)
      if (model && model.holidays !== undefined) holidayConfig(model.holidays);   // and the regions whose holidays it shows
      const seen = new Set();
      (model.people || []).forEach((m1) => {
        seen.add(m1.id);
        let p = people.get(m1.id);
        if (!p && m1.state === 'away') return;
        if (!p) {
          p = { id: m1.id, look: null, slot: -1, x: 0, y: 0, dir: 'down', mode: 'stand', path: [], goalKey: null,
                coffee: null, nextCoffee: 0, idleSince: 0, born: performance.now(), spawn: !first };
          people.set(m1.id, p);
          p.fresh = true;
        }
        if (p.zone !== zoneOf(m1)) { p.zone = zoneOf(m1); p.slot = -1; }
        if (p.look == null) p.look = pickLook(p);
        if (p.nick == null) p.nick = pickFree(p, NICK.length, 'nick');
        p.leaving = false;
        const was = p.state, wasAct = p.action, wasNow = p.now, wasHelp = p.helpers || 0, wasDoing = p.doing || '', noted0 = p.lastNote;
        p.state = m1.state || 'work'; p.action = m1.action || null; p.wait = m1.wait || null;
        p.nameRu = m1.name || ''; p.nameEn = m1.name_en || ''; p.nowRu = m1.now || ''; p.nowEn = m1.now_en || ''; p.noteRu = m1.note || ''; p.noteEn = m1.note_en || '';
        localize(p); p.helpers = m1.helpers || 0; p.dim = m1.dim ? 1 : 0;
        p.live = m1.live || null; p.since = m1.since || null; p.where = m1.where || ''; p.updated = m1.updated || '';
        p.doing = m1.doing || ''; p.next = m1.next || '';                   // its task list's step and the one after, portfolio rows only
        if (p.doing) { p.lastDoing = p.doing; p.lastDoingAt = Date.now(); }
        const stepNew = !first && !p.fresh && !!p.doing && p.doing !== wasDoing;
        if (first) { if (p.name || p.state === 'wait') note(p, p.state === 'wait' ? 'waitYou' : p.state === 'idle' ? 'rests' : 'works', p.state === 'wait' ? 'wait' : 'seed', m1.since > 1e12 ? m1.since : Date.now() - 1); }
        else if (p.fresh) note(p, 'arrive', 'arrive');
        else if (p.state !== was) {
          if (p.state === 'wait') note(p, p.wait === 'permission' ? 'waitPerm' : 'waitYou', 'wait');
          else if (p.state === 'away') note(p, 'left', 'away');
          else if (p.state === 'idle') { if (was === 'work' || was === 'think' || was === 'tidy') { note(p, 'done', 'done'); p.doneAt = me.clock(); } }
          else if (p.state === 'tidy') note(p, 'tidy', 'work');
          else if (p.state === 'work' && was !== 'think') note(p, LIVE3[p.action] ? p.action : 'works', 'work');
          else if (p.state === 'phone') note(p, 'waitOthers', 'phone');
          else if (p.state === 'watch') note(p, 'waitRun', 'watch');
        } else if (p.state === 'work' && !p.doing && p.action && p.action !== wasAct && Date.now() - (p.lastNote || 0) > 240000) note(p, LIVE3[p.action] ? p.action : 'works', 'work');
        else if (p.now && wasNow && p.now !== wasNow) note(p, 'newMap', 'now');
        if (stepNew && p.lastNote === noted0 && (p.state === 'work' || p.state === 'think') && Date.now() - (p.lastStep || 0) > 60000) {
          note(p, 'step', 'work'); p.lastStep = Date.now();                // it says what it takes on next
        }
        if (p.state === 'idle' && was !== 'idle') { p.idleSince = performance.now(); p.nextCoffee = performance.now() + 2500 + Math.random() * 5000; }   // a pause: off to the kitchen
        if (p.doneAt && (p.state !== 'idle' || p.helpers > wasHelp)) p.doneAt = 0;   // the session's next event puts the tick away
        if (!first && p.state === 'wait' && was !== 'wait') waitHooks.forEach((f) => { try { f(p.id, p.wait); } catch (e) { /* a listener never stops the model */ } });
      });
      people.forEach((p, id) => { if (!seen.has(id) && !p.leaving) { p.leaving = true; p.goalKey = null; if (!first && p.state !== 'away') note(p, 'left', 'away'); } });
      buildScene();
      if (first) {
        if (!people.size) return;                       // nobody yet: the first people to arrive are placed, not walked in
        first = false;
        people.forEach((p) => { p.fresh = false; place(p); });
        syncBots(true);                                  // helpers already at work stand by their desks, nobody walks in
      } else {
        people.forEach((p) => {
          if (!p.fresh) return;
          p.fresh = false;
          if (p.seat && !reduce) { p.x = scene.door.x; p.y = scene.door.y; p.mode = 'walk'; p.goalKey = null; } else place(p);
        });
      }
      if (reduce) { people.forEach((p) => { place(p); }); syncBots(true); }
    }

    // ----------------------------------------------------------- helpers: little people who come in through the door and stand by the desk
    function botSpot(p, slot) {                                             // beside the chair: two flank it, the third a step behind
      const st = p.seat;
      if (!st) return null;
      const o = st.side ? [[-17, 5], [-9, 13], [19, 11]][slot] : [[-17, -13], [17, -13], [0, -26]][slot];   // the far side: above the desk's edge, or the desk hides them
      return { x: st.x + o[0], y: st.y + o[1] };
    }
    function botTo(b, to, snap) {
      b.goalKey = to.x + ',' + to.y;
      if (snap || reduce) { b.x = to.x; b.y = to.y; b.path = []; b.mode = 'stand'; b.dir = 'down'; }
      else { b.path = path(b, to); b.mode = 'walk'; }
    }
    function syncBots(snap) {                                               // as many helpers by each desk as its session runs, up to three
      if (!scene) return;
      people.forEach((p) => {
        const want = p.seat && !p.leaving && p.state !== 'away' ? Math.min(BOT_MAX, p.helpers || 0) : 0;
        let mine = bots.filter((b) => b.owner === p.id && !b.leaving).sort((a, b) => a.slot - b.slot);
        mine.slice(want).forEach((b) => { b.leaving = true; botTo(b, scene.door, false); });   // the last to come leaves first
        mine = mine.slice(0, want);
        while (mine.length < want) {
          let slot = 0;
          while (mine.some((b) => b.slot === slot)) slot++;
          const b = { owner: p.id, slot, x: scene.door.x, y: scene.door.y, path: [], dir: 'up', walkT: 0, mode: 'walk', leaving: false, goalKey: null };
          bots.push(b); mine.push(b);
          botTo(b, botSpot(p, slot), snap);
        }
        mine.forEach((b) => {                                               // the desk moved (a pod grew): one standing moves with it, one walking turns
          const to = botSpot(p, b.slot);
          if (to && to.x + ',' + to.y !== b.goalKey) botTo(b, to, snap || b.mode !== 'walk');
        });
      });
      bots.forEach((b) => { if (!b.leaving && !people.has(b.owner)) { b.leaving = true; botTo(b, scene.door, false); } });
    }
    function stepBots(dt) {
      syncBots(false);
      for (let i = bots.length - 1; i >= 0; i--) {
        const b = bots[i];
        if (b.path.length) {
          let budget = SPEED * 1.15 * dt;                                    // they hurry a little
          while (budget > 0 && b.path.length) {
            const n = b.path[0], dx = n.x - b.x, dy = n.y - b.y, d = Math.hypot(dx, dy);
            if (d <= budget) { b.x = n.x; b.y = n.y; b.path.shift(); budget -= d; }
            else { b.x += dx / d * budget; b.y += dy / d * budget; budget = 0; }
            if (d > 0.01) b.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
          }
          b.walkT += dt;
          if (!b.path.length) { b.mode = 'stand'; b.dir = 'down'; }
        }
        if (b.leaving && !b.path.length) bots.splice(i, 1);
      }
    }
    function doneShown(p) { return !!p.doneAt && p.state === 'idle' && me.clock() - p.doneAt < DONE_MS; }

    function target(p) {
      if (p.leaving || p.state === 'away') return { x: scene.door.x, y: scene.door.y, pose: 'leave', face: 'down' };
      const st = p.state;
      if (st === 'wait' || st === 'watch' || st === 'phone') return { x: p.stand.x, y: p.stand.y, pose: st === 'wait' ? 'hand' : st, face: st === 'watch' && p.seat.face === 'up' ? 'up' : 'down' };
      if ((st === 'work' || st === 'think') && p.meetSeat) return { x: p.meetSeat.x, y: p.meetSeat.y, pose: 'sitSide', face: p.meetSeat.face };
      if (st === 'idle' && p.coffee) return { x: p.coffee.x, y: p.coffee.y, pose: p.coffee.pose, face: p.coffee.face || 'up' };
      return { x: p.seat.x, y: p.seat.y, pose: st === 'idle' ? 'rest' : 'sit', face: p.seat.face };
    }

    function place(p) {
      if (!p.seat) return;
      const t = target(p);
      p.x = t.x; p.y = t.y; p.path = []; p.mode = t.pose; p.pose = t.pose; p.face = t.face; p.dir = t.face; p.goalKey = t.x + ',' + t.y; p.arrived = performance.now();
    }

    // ----------------------------------------------------------- simulation
    function release(p) { if (p.coffeeIdx != null && scene && scene.coffee[p.coffeeIdx]) scene.coffee[p.coffeeIdx].taken = null; p.coffee = null; p.coffeeIdx = null; }
    function leaveMeeting(p) { if (p.meetIdx != null && scene && scene.meet[p.meetIdx]) scene.meet[p.meetIdx].taken = null; p.meetSeat = null; p.meetIdx = null; }
    function takeSpot(p, now, avoidRoom) {
      // an idle person goes somewhere: the kitchen first, then anywhere free, rarely to the same room twice in a row
      const free = [];
      scene.coffee.forEach((s, i) => { if (!s.taken) free.push(i); });
      if (!free.length) return false;
      const mate = free.filter((i) => scene.coffee[i].pair && scene.coffee[i].pair.taken);
      if (mate.length && Math.random() < 0.8) free.splice(0, free.length, mate[0]);
      let pool = free.filter((i) => scene.coffee[i].room !== avoidRoom);
      if (!pool.length) pool = free;
      if (!avoidRoom) { const k = pool.filter((i) => scene.coffee[i].room === 'kitchen'); if (k.length) pool = k; }
      const idx = pool[Math.floor(Math.random() * pool.length)];
      scene.coffee[idx].taken = p.id; p.coffeeIdx = idx; p.coffee = scene.coffee[idx]; p.moveAt = 0; p.visits = (p.visits || 0) + 1;
      return true;
    }
    let meeting = null, meetNext = 0;
    function teamCalls(now) {
      // a team with two or more working sessions meets in the meeting room for a minute or so, now and then
      if (!meetNext) meetNext = now + (window.OfficeView && window.OfficeView.meetAfter != null ? window.OfficeView.meetAfter : 90000);
      const busy = (p) => !p.leaving && (p.state === 'work' || p.state === 'think');
      if (meeting) {
        const left = meeting.ids.map((id) => people.get(id)).filter((p) => p && busy(p));
        if (now > meeting.until || left.length < 2) {
          meeting.ids.forEach((id) => { const p = people.get(id); if (p) leaveMeeting(p); });
          meeting = null; meetNext = now + 240000 + Math.random() * 180000;
        }
        return;
      }
      if (now < meetNext || !scene.meet.length) return;
      const teams = {};
      people.forEach((p) => { if (busy(p) && p.seat && p.mode !== 'walk') (teams[p.zone] = teams[p.zone] || []).push(p); });
      const cands = Object.keys(teams).filter((k) => teams[k].length >= 2);
      if (!cands.length) { meetNext = now + 30000; return; }
      const team = teams[cands[Math.floor(Math.random() * cands.length)]].slice(0, scene.meet.length);
      meeting = { zone: team[0].zone, ids: team.map((p) => p.id), until: now + 60000 + Math.random() * 30000 };
      team.forEach((p, i) => { p.meetIdx = i; p.meetSeat = scene.meet[i]; scene.meet[i].taken = p.id; });
    }

    function step(dt, now) {
      if (!scene) return;
      teamCalls(now);
      // idle people wander: the kitchen, the lounge, the water, a plant to water, the printer; then somewhere else
      people.forEach((p) => {
        if (p.leaving) return;
        if (p.state !== 'work' && p.state !== 'think' && p.meetSeat) leaveMeeting(p);
        if (p.state === 'idle') {
          if (!p.coffee) { if (now > p.nextCoffee && (p.mode === 'rest' || p.mode === 'sit')) { if (!takeSpot(p, now)) p.nextCoffee = now + 15000; } }
          else if (p.mode !== 'walk' && !p.path.length) {
            if (!p.moveAt) { const d = p.coffee.dwell; p.moveAt = now + d[0] + Math.random() * (d[1] - d[0]); }
            else if (now > p.moveAt && !reduce && !p.stay) { const room = p.coffee.room; release(p); takeSpot(p, now, room); }
          }
        } else if (p.coffee) release(p);
      });
      const removal = [];
      people.forEach((p) => {
        if (!p.seat && !p.leaving) return;
        const t = p.seat ? target(p) : { x: scene.door.x, y: scene.door.y, pose: 'leave', face: 'down' };
        const key = t.x + ',' + t.y;
        if (key !== p.goalKey) {
          // the room moved (a pod grew, the window changed) while the person stayed put: move the person with it, do not send them walking
          const layoutOnly = p.pose === t.pose && p.mode !== 'walk' && p.mode !== 'leave' && !p.leaving && t.pose !== 'sitSide' && !p.coffee;
          p.goalKey = key; p.pose = t.pose; p.face = t.face;
          if (reduce || layoutOnly) { p.x = t.x; p.y = t.y; p.path = []; p.mode = t.pose; p.dir = t.face; p.arrived = now; }
          else { p.path = path(p, t); p.mode = 'walk'; }
        }
        if (p.path.length) {
          let budget = SPEED * dt;
          while (budget > 0 && p.path.length) {
            const n = p.path[0], dx = n.x - p.x, dy = n.y - p.y, d = Math.hypot(dx, dy);
            if (d <= budget) { p.x = n.x; p.y = n.y; p.path.shift(); budget -= d; }
            else { p.x += dx / d * budget; p.y += dy / d * budget; budget = 0; }
            if (d > 0.01) p.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
          }
          p.walkT = (p.walkT || 0) + dt;
          if (!p.path.length) { p.mode = p.pose; p.dir = p.face; p.arrived = now; }
        }
        if (p.leaving && !p.path.length && p.mode === 'leave') removal.push(p.id);
        if (p.state === 'away' && !p.path.length && p.mode === 'leave' && !p.keep) removal.push(p.id);
      });
      removal.forEach((id) => { const p = people.get(id); if (p && (p.leaving || p.state === 'away')) { release(p); leaveMeeting(p); people.delete(id); if (PARTS) dropLook(id); } });
      if (removal.length) buildScene();
      stepBots(dt);
    }

    // ----------------------------------------------------------- drawing (cozy)
    const PAL0 = {
      planks: ['#c08a5a', '#b88152', '#c7956a', '#bb8657'], seam: '#8a5b39', seamHi: 'rgba(255,230,190,.18)',
      wall: '#efe0c2', wallStripe: '#e7d4b2', wainsHi: '#c8935f', wains: '#a8744a', wainsLo: '#8c5d3a', base: '#5e3b25', cap: '#4a2f20',
      frame: '#f4f1ea', line: '#3b3446', top: '#e9e4ef', ink: '#3b2a1e', cream: '#fff7e6', shadow: 'rgba(60,30,10,.28)',
      void: '#2a1d15', sill: '#f7f3ea', sillLo: '#d8d0c4', mat: '#7b5b3a', matHi: '#9b7a52', glass: 'rgba(170,215,240,.75)', glassHi: 'rgba(255,255,255,.6)',
    };
    let PAL = PAL0;
    const RUGS0 = [['#8a9bc4', '#6c7da6', '#b4c1e0'], ['#6f9fb8', '#557f97', '#9dc5d8'], ['#7fae8e', '#628f71', '#a8d0b2'], ['#a88fc4', '#8a72a6', '#cab8e0'],
      ['#d4a35e', '#b38343', '#ecc890'], ['#9fbf6f', '#7f9f52', '#c2dc98'], ['#d48f8f', '#b37070', '#ecb6b4'], ['#b0a597', '#8f8476', '#d0c7ba'], ['#b5604a', '#8f4636', '#d98a63'],
      ['#5d6f8f', '#4a5a78', '#8597b8'], ['#c98a3e', '#a06a2a', '#e8b26a']];
    const RUG_OF = { hub: 0, flagship: 1, fleet: 2, upstream: 3, programs: 4, content: 5, career: 6, personal: 7, lounge: 8, meeting: 9, kitchen: 10 };
    let RUGS = RUGS0;
    function rugOf(key) { return RUGS[RUG_OF[key] != null ? RUG_OF[key] : hash(key) % 8]; }
    function rnd(a, b) { let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x632be5ab, 0xc2b2ae35); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; return (h >>> 0) / 4294967296; }

    // ----------------------------------------------------------- themes: what each era paints (THEME_IDS above)
    // cozy is the office as drawn below. The others swap palettes and add their own floors, walls, light, monitors and
    // props; every one keeps the people, their places, the bubbles, the amber of a wait and the red of a server down.
    const LIT0 = { zone: '255,196,128', server: '110,160,255', lamp: '255,186,104', mon: '130,185,255', win: '150,170,255', fire: '255,150,60', fish: '90,210,255',
      pend: '255,188,108', pendCore: '255,222,160', floor: '255,184,100' };
    const WARM0 = { grade: '255,166,90', a0: 0.18, a1: 0.12, lamp: '255,214,150', pend: '255,214,150', floor: '255,214,150' };
    const NEON = ['255,70,200', '70,230,255', '170,110,255', '90,150,255'];   // pink, cyan, violet, blue: never the amber of a wait or the red of a fault
    const neonOf = (n) => NEON[((n % NEON.length) + NEON.length) % NEON.length];
    const cv = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c; };
    function ramp(hex) { const n = parseInt(hex.slice(1), 16), [L, C, h] = lchOf(n >> 16, (n >> 8) & 255, n & 255); return [hex, lch(L - 0.1, C * 0.95, h), lch(Math.min(0.95, L + 0.12), C * 0.8, h)]; }
    function neonRamp(r) { const n = parseInt(r[1].slice(1), 16), h = lchOf(n >> 16, (n >> 8) & 255, n & 255)[2]; return [lch(0.42, 0.13, h), lch(0.74, 0.19, h), lch(0.9, 0.11, h)]; }
    let TH = null, thSeen = -1, thc = null, noteSeen = null;
    function themeSync() {                                                  // the theme the page paints now; its caches go with the old one
      if (thSeen !== TS.ver) {
        thSeen = TS.ver; TH = THEMES[TS.id] || THEMES.cozy;
        PAL = TH.pal ? Object.assign({}, PAL0, TH.pal) : PAL0; RUGS = TH.rugs || RUGS0;
        if (scene) scene.bg = null;
        panoKey = ''; vig = null; thc = null;
      }
      if (!thc || thc.scene !== scene || thc.lang !== LANG) { if (thc && scene && thc.scene === scene) scene.bg = null; thc = { scene, lang: LANG }; }
      if (TS.note && TS.note !== noteSeen) {                                // a title for the era or the theme just shown
        noteSeen = TS.note;
        const n = TS.note, th = U.themes || {}, er = U.eras || {};
        if (n.off) cam.banner = { t0: performance.now(), quick: true, text: U.travelOff };
        else if (n.era && n.travel) cam.banner = { t0: performance.now(), text: (n.first ? th.travel + ' · ' : '') + er[n.era] + ' · ' + th[n.era] };
        else cam.banner = { t0: performance.now(), quick: !n.era, text: th[n.era || n.mode] };
      }
    }
    me.themeNext = function () {                                            // T: the next era from the one on screen; time travel goes on from it
      const cur = TS.jump ? TS.jump.to : TS.id, next = T_ORDER[(T_ORDER.indexOf(cur) + 1) % T_ORDER.length];
      setThemeMode(next, { by: 'key', jump: !!scene });
      return next;
    };
    me.travelToggle = function () {                                         // the hourglass (Shift+T): eras change by themselves, or stay
      setTravel(!TS.auto, { by: 'key', jump: !!scene });
      return TS.auto;
    };
    me.themeState = () => ({ mode: TS.mode, id: TS.id, auto: TS.auto, jump: !!TS.jump, src: TS.src, asrc: TS.asrc, every: TS.every });   // tests

    function spr(key, w, h, paint) {                                        // an era's still piece, painted once: one drawImage a frame instead of many rects
      const c = TH._spr || (TH._spr = {});
      if (!c[key]) { const s1 = cv(w, h), g = s1.getContext('2d'); paint((col, x, y, ww, hh) => { g.fillStyle = col; g.fillRect(x, y, ww, hh); }); c[key] = s1; }
      return c[key];
    }
    // the era's monitor: a cream terminal (the 1970s) or a putty CRT (the 1990s); the screen is the same 12 x 7 as today's,
    // and shows the same kinds of work: code that grows, terminal lines and a cursor, a page, an amber prompt while it waits
    function crt(x, foot, front, o, on, t, i) {
      const M = TH.monitor, y = foot - 15;
      if (!front) {                                                         // its back, over the far person's desk
        ctx.drawImage(spr('crtB', 16, 15, (R) => {
          R(M.ink, 3, 1, 10, 1); R(M.ink, 1, 2, 14, 1); R(M.ink, 0, 3, 16, 11);
          R(M.back, 4, 2, 8, 1); R(M.back, 2, 3, 12, 2); R(M.back, 1, 5, 14, 8); R(M.backLo, 1, 12, 14, 1);
          R(M.backLo, 5, 3, 6, 1); R(M.backLo, 4, 7, 8, 1); R(M.backLo, 4, 9, 8, 1);   // vents
          R(M.hi, 2, 5, 12, 1);
        }), x, y);
        return;
      }
      ctx.drawImage(spr('crtF', 16, 15, (R) => {
        R(M.ink, 1, 0, 14, 1); R(M.ink, 0, 1, 16, 12); R(M.ink, 1, 13, 14, 1); R(M.ink, 4, 14, 8, 1);
        R(M.body, 1, 1, 14, 12); R(M.hi, 1, 1, 14, 1); R(M.shade, 1, 11, 14, 2);
      }), x, y);
      eraScreen(x + 2, y + 3, o, on, t, i, M.scr);
      ctx.drawImage(spr('crtC', 16, 15, (R) => { R(M.scr.edge, 2, 3, 1, 1); R(M.scr.edge, 13, 3, 1, 1); R(M.scr.edge, 2, 9, 1, 1); R(M.scr.edge, 13, 9, 1, 1); }), x, y);   // the tube's round corners
      if (on || o.state === 'wait') { ctx.fillStyle = M.led; ctx.fillRect(x + 12, y + 11, 2, 1); }
    }
    function eraScreen(sx, sy, o, on, t, i, S) {
      const R = (c, x, y, w, h) => { ctx.fillStyle = c; ctx.fillRect(sx + x, sy + y, w, h); }, act = o.action;
      if (o.state === 'wait') { R(S.bg, 0, 0, 12, 7); if (Math.floor(t * 2) % 2) { R('#ffb347', 1, 3, 2, 1); R('#ffb347', 4, 3, 4, 1); } return; }   // the same amber in every era
      if (!on) { R(S.off, 0, 0, 12, 7); R(S.offHi, 1, 1, 3, 1); R(S.offHi, 1, 2, 1, 1); return; }
      const h = hash(o.id);
      if (o.state === 'tidy') {                                              // lines fold into the top one, a bar fills under them
        R(S.bg, 0, 0, 12, 7);
        const k = reduce ? 0.5 : (t * 0.6 + i * 0.2) % 1;
        for (let r = 0; r < 3; r++) R(S.code[(h + r) % S.code.length], 1, 1 + Math.round(r * 2 * (1 - k)), Math.max(1, Math.round((10 - r * 2) * (1 - k * (r + 1) / 3))), 1);
        R(S.bar, 1, 6, Math.max(1, Math.round(10 * k)), 1);
        return;
      }
      if (act === 'browser' || act === 'web' || act === 'read') {           // a page: a title bar and lines that scroll; reading scrolls slower
        R(S.page, 0, 0, 12, 7); R(S.title, 0, 0, 12, 1);
        const st = Math.floor(t * (act === 'read' ? 0.8 : 2.5) + i);
        for (let r = 0; r < 3; r++) { const k = st + r, len = 4 + ((h >>> (k % 11)) + k * 5) % 7; R(act !== 'read' && k % 4 === 1 ? S.link : S.text, 1, 2 + r * 2, Math.min(10, len), 1); }
        return;
      }
      const run = act === 'run', step = Math.floor(t * (run ? 3 : 1.4) + i);
      R(run ? S.term : S.bg, 0, 0, 12, 7);
      for (let r = 0; r < 3; r++) {                                          // three lines, scrolling up one at a time
        const k = step + r, len = 2 + ((h >>> (k % 13)) + k * 7) % 9;
        if (run) R(S.run[k % 4 === 0 ? 1 : 0], 1, 1 + r * 2, Math.min(10, len), 1);
        else { const ind = (k % 3) * 2; R(S.code[(h + k) % S.code.length], 1 + ind, 1 + r * 2, Math.min(10 - ind, len), 1); }
      }
      if (run && Math.floor(t * 3) % 2) R(S.cursor, 1, 6, 2, 1);
    }

    // the 1970s machine room: tape drives instead of racks, a console of lamps instead of the wall of screens
    function tapeDrive(o, t) {
      const r = o.real ? scene.racks.find((q) => q.obj === o) : null, run = !r || r.s.status !== 'down', h = Math.max(32, o.h), x = o.x, y = o.foot - h;
      const R = (c, xx, yy, w, hh) => { ctx.fillStyle = c; ctx.fillRect(x + xx, y + yy, w, hh); };
      ctx.drawImage(spr('tape' + h, 16, h, (P) => {
        P('#2f3034', 0, 0, 16, h); P('#c9ccc4', 1, 1, 14, h - 2); P('#e4e6de', 1, 1, 14, 1); P('#a7aba3', 1, h - 3, 14, 2);
        P('#24272c', 2, 3, 12, 11); P('#3b4148', 2, 3, 12, 1);                     // the glass door
        [[5, 8], [10, 8]].forEach(([cx, cy]) => { P('#8e9399', cx - 1, cy - 2, 3, 5); P('#8e9399', cx - 2, cy - 1, 5, 3); P('#dfe2e4', cx - 1, cy - 1, 3, 3); });   // two reels
        P('#6b4a2a', 6, 12, 4, 1);                                                    // the tape between them
        for (let yy = 19; yy < h - 4; yy += 3) P('#a9ada6', 2, yy, 12, 1);
      }), x, y);
      [[5, 8], [10, 8]].forEach(([cx, cy], k) => {                                  // a spoke goes round while it runs
        const a = run && !reduce ? Math.floor(t * (k ? 7 : 5) + (o.phase || 0) * 9) % 4 : 0, sp = [[0, -1], [1, 0], [0, 1], [-1, 0]][a];
        R('#4a4f56', cx + sp[0], cy + sp[1], 1, 1);
      });
      for (let j = 0; j < 6; j++) {
        const lit = run && rnd(j + Math.floor(t * 3) * 7, Math.floor(x)) > 0.45;
        R(lit ? ['#ff6a4a', '#ffd35a', '#7aff8a'][j % 3] : '#5a5a54', 2 + j * 2, 16, 1, 1);
      }
      return true;
    }
    function lampConsole(o, t) {
      const fw = ANIM.A_WALL ? ANIM.A_WALL[0] : o.w, x = o.x, y = o.y, h = o.h, ph = Math.round(h * 0.55);
      ctx.drawImage(spr('cons' + fw + 'x' + h, fw, h, (R) => {
        R('#2e2a26', 0, 0, fw, h); R('#d8cfb8', 1, 1, fw - 2, h - 2); R('#ebe4d2', 1, 1, fw - 2, 1); R('#b8ae96', 1, h - 3, fw - 2, 2);
        R('#25252a', 3, 3, fw - 6, ph);
        for (let c = 0; c + 12 < fw; c += 4) { R('#5a554c', 6 + c, ph + 6, 2, 3); R('#8a8478', 6 + c, ph + 6, 2, 1); }   // switches
      }), x, y);
      const n = reduce ? 0 : Math.floor(t * 2) % 6, cols = ['#ff6a4a', '#ffd35a', '#7aff8a', '#ffffff'];
      ctx.drawImage(spr('lamps' + fw + 'x' + h + ':' + n, fw, h, (R) => {           // the lamps, one of six patterns at a time
        for (let r = 0; r * 3 + 6 < ph; r++) for (let c = 0; c * 3 + 8 < fw; c++) R(rnd(c + r * 31 + n * 5, 7) > 0.5 ? cols[(c * 7 + r) % cols.length] : '#3d3d42', 5 + c * 3, 5 + r * 3, 2, 1);
      }), x, y);
      return true;
    }

    // the 1990s: a fabric panel on every desk between the two places, partitions between the desks, a panel behind the far chairs
    const FAB = { top: '#d6d9de', face: '#8c90a8', faceHi: '#979bb2', lo: '#686c84', edge: '#4c5064' };
    function cubDivider(d) {
      ctx.drawImage(spr('div', 46, 10, (R) => { R(FAB.edge, 0, 0, 46, 10); R(FAB.top, 1, 1, 44, 1); R(FAB.face, 1, 2, 44, 7); R(FAB.lo, 1, 8, 44, 1); for (let xx = 1; xx < 44; xx += 3) R(FAB.faceHi, xx + 1, 3 + (xx % 2) * 2, 1, 1); }), d.x + 1, d.y + 10);
    }
    function cubPartition(d) {
      const ends = [d.x];
      const last = !scene.desks.some((q) => q.zone === d.zone && q.i === d.i + 1);
      if (last) ends.push(d.x + 48);
      const img = spr('part', 6, 79, (R) => {
        R(FAB.edge, 0, 0, 6, 68); R(FAB.face, 1, 0, 4, 68); R(FAB.top, 1, 0, 4, 1); R(FAB.top, 2, 0, 1, 68); R(FAB.lo, 4, 0, 1, 68);
        R(FAB.edge, 0, 68, 6, 11); R(FAB.face, 1, 68, 4, 9); R(FAB.top, 1, 68, 4, 1); R(FAB.faceHi, 2, 71, 1, 1); R(FAB.faceHi, 3, 74, 1, 1); R(FAB.lo, 1, 76, 4, 1);   // its end, seen from the front
      });
      ends.forEach((x) => ctx.drawImage(img, x - 3, d.y - 18));
    }
    function cubBack(d) {
      ctx.drawImage(spr('back', 48, 14, (R) => { R(FAB.edge, 0, 0, 48, 14); R(FAB.top, 1, 1, 46, 2); R(FAB.face, 1, 3, 46, 10); R(FAB.lo, 1, 12, 46, 1); for (let xx = 1; xx < 46; xx += 3) R(FAB.faceHi, xx + 1, 5 + (xx % 2) * 3, 1, 1); }), d.x, d.y - 19);
    }

    // era floors, painted once with the room
    function tiles(g, f, sz, base, alt, seam, hi, dot) {                   // square panels with a seam and a lit edge; now and then a perforated one
      g.save(); g.beginPath(); g.rect(f.x, f.y, f.w, f.h); g.clip();
      for (let y = f.y - (f.y % sz); y < f.y + f.h; y += sz) for (let x = f.x - (((f.x % sz) + sz) % sz); x < f.x + f.w; x += sz) {
        const r = rnd(x * 3 + 5, y * 7 + 1);
        g.fillStyle = alt && r > 0.55 ? alt : base; g.fillRect(x, y, sz, sz);
        g.fillStyle = hi; g.fillRect(x, y, sz, 1); g.fillRect(x, y, 1, sz);
        g.fillStyle = seam; g.fillRect(x, y + sz - 1, sz, 1); g.fillRect(x + sz - 1, y, 1, sz);
        if (dot && r < 0.2) { g.fillStyle = dot; for (let yy = 3; yy < sz - 2; yy += 3) for (let xx = 3; xx < sz - 2; xx += 3) g.fillRect(x + xx, y + yy, 1, 1); }
      }
      g.restore();
    }
    function speckle(g, f, base, flecks, dens, seed) {                      // a carpet or a lino: one colour and flecks of others
      g.fillStyle = base; g.fillRect(f.x, f.y, f.w, f.h);
      for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++) {
        const r = rnd(x * 7 + seed, y * 13 + seed);
        if (r < dens) { g.fillStyle = flecks[Math.floor(r / dens * flecks.length)]; g.fillRect(x, y, 1, 1); }
      }
    }
    function speckleTiles(g, f) { tiles(g, f, 16, '#e3ded2', '#dcd6c9', '#c7c0b0', '#ece8de', null); for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++) if (rnd(x * 3 + 1, y * 5 + 7) < 0.06) { g.fillStyle = '#b9b2a3'; g.fillRect(x, y, 1, 1); } }
    function carpetTiles(g, f, a, b, flecks) {                              // 1990s carpet tiles, laid in turns
      g.save(); g.beginPath(); g.rect(f.x, f.y, f.w, f.h); g.clip();
      for (let y = f.y - (f.y % 32); y < f.y + f.h; y += 32) for (let x = f.x - (((f.x % 32) + 32) % 32); x < f.x + f.w; x += 32) {
        const turn = ((x + y) / 32) % 2;
        g.fillStyle = turn ? a : b; g.fillRect(x, y, 32, 32);
        g.fillStyle = flecks[0];
        for (let k = 2; k < 32; k += 4) { if (turn) g.fillRect(x + k, y, 1, 32); else g.fillRect(x, y + k, 32, 1); }
      }
      g.restore();
      for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++) { const r = rnd(x * 5 + 3, y * 11 + 9); if (r < 0.08) { g.fillStyle = flecks[1 + (r < 0.04 ? 0 : 1)]; g.fillRect(x, y, 1, 1); } }
    }

    // neon: signs where the set hangs its pictures, strips along the walls, the rugs' edges and the wet floor, all baked once
    const GLYPH = { A: ['.#.', '#.#', '###', '#.#', '#.#'], C: ['.##', '#..', '#..', '#..', '.##'], E: ['###', '#..', '##.', '#..', '###'], F: ['###', '#..', '##.', '#..', '#..'],
      I: ['###', '.#.', '.#.', '.#.', '###'], N: ['#..#', '##.#', '#.##', '#..#', '#..#'], O: ['###', '#.#', '#.#', '#.#', '###'], R: ['##.', '#.#', '##.', '#.#', '#.#'],
      К: ['#.#', '#.#', '##.', '#.#', '#.#'], И: ['#..#', '#.##', '##.#', '#..#', '#..#'], Ф: ['.#.', '###', '#.#', '###', '.#.'], Э: ['##.', '..#', '.##', '..#', '##.'],
      2: ['##.', '..#', '.#.', '#..', '###'], 4: ['#.#', '#.#', '###', '..#', '..#'], 7: ['###', '..#', '.#.', '.#.', '.#.'], '/': ['..#', '..#', '.#.', '#..', '#..'],
      '<': ['..#', '.#.', '#..', '.#.', '..#'], '>': ['#..', '.#.', '..#', '.#.', '#..'], ' ': ['.', '.', '.', '.', '.'] };
    Object.assign(GLYPH, { О: GLYPH.O, С: GLYPH.C, Е: GLYPH.E, Р: ['##.', '#.#', '##.', '#..', '#..'] });
    const SIGN_ICONS = {
      cup: ['..#.#..', '.#.#...', '#####..', '#...###', '#...#.#', '#...###', '.###...'],
      heart: ['.##.##.', '#..#..#', '#.....#', '.#...#.', '..#.#..', '...#...'],
      bolt: ['..###', '.##..', '##...', '####.', '..##.', '.##..', '#....'],
      arrow: ['....#..', '.....#.', '#######', '.....#.', '....#..'],
      wave: ['.#...#...#.', '#.#.#.#.#.#', '...#...#...'],
      star: ['..#..', '#####', '.###.', '.#.#.', '#...#'],
    };
    function bitmap(parts) {                                                // words and icons side by side, centred on one line
      const rows = parts.map((p) => (SIGN_ICONS[p] ? SIGN_ICONS[p] : (() => { const out = ['', '', '', '', '']; [...p].forEach((ch, i) => { const gl = GLYPH[ch] || GLYPH[' ']; gl.forEach((r, j) => { out[j] += (i ? '..' : '') + r; }); }); return out; })()));
      const h = Math.max.apply(null, rows.map((r) => r.length)), out = new Array(h).fill('');
      rows.forEach((r, k) => { const top = Math.floor((h - r.length) / 2), w = r[0].length; for (let j = 0; j < h; j++) out[j] += (k ? '..' : '') + (j >= top && j < top + r.length ? r[j - top] : '.'.repeat(w)); });
      return out;
    }
    function tube(rows, col, dim) {                                         // lit pixels a pale core, a 1 px rim in the colour around them
      const h = rows.length, w = rows[0].length, c = cv(w + 2, h + 2), g = c.getContext('2d'), on = (x, y) => y >= 0 && y < h && x >= 0 && x < w && rows[y][x] === '#';
      const [r, gg, b] = col.split(',').map(Number), core = dim ? 'rgb(' + [r, gg, b].map((v) => Math.round(v * 0.32)).join(',') + ')' : 'rgb(' + [r, gg, b].map((v) => Math.round(v + (255 - v) * 0.6)).join(',') + ')';
      for (let y = -1; y <= h; y++) for (let x = -1; x <= w; x++) {
        if (on(x, y)) { g.fillStyle = core; g.fillRect(x + 1, y + 1, 1, 1); }
        else if (!dim && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => on(x + dx, y + dy))) { g.fillStyle = 'rgba(' + col + ',.42)'; g.fillRect(x + 1, y + 1, 1, 1); }
      }
      return c;
    }
    function blurOf(src, steps) {                                           // a soft glow: halve a few times, then back up, smoothly
      let c = src;
      for (let i = 0; i < steps; i++) { const n = cv(c.width / 2, c.height / 2), g = n.getContext('2d'); g.imageSmoothingEnabled = true; g.drawImage(c, 0, 0, n.width, n.height); c = n; }
      const out = cv(src.width, src.height), g = out.getContext('2d'); g.imageSmoothingEnabled = true; g.drawImage(c, 0, 0, out.width, out.height);
      return out;
    }
    function neonSigns() {                                                  // which pictures become signs, and what each says
      if (thc.signs) return thc.signs;
      const xl = scene.vwalls[0].x, xr = scene.vwalls[2].x, mid = (xl + xr) / 2, en = LANG !== 'ru', out = [];
      const groups = [];
      scene.wallDeco.forEach((d) => {                                       // pictures that hang side by side make one sign
        const im = BASE[d.img] || imgs[d.img]; if (!im) return;
        const g = groups.find((q) => q.y === (d.y < 2 * T ? 0 : 1) && Math.abs(q.x1 - d.x) < 12 && d.x > xl === q.x0 > xl);
        if (g) { g.x1 = Math.max(g.x1, d.x + im.width); g.d.push(d); } else groups.push({ y: d.y < 2 * T ? 0 : 1, x0: d.x, x1: d.x + im.width, yy: d.y, d: [d] });
      });
      const work = groups.filter((g) => !g.y && g.x0 > xl && g.x1 < xr).sort((a, b) => Math.abs((a.x0 + a.x1) / 2 - mid) - Math.abs((b.x0 + b.x1) / 2 - mid));
      const cycle = [['</>'], ['heart'], ['24/7'], ['bolt'], ['wave'], ['star'], ['arrow']];
      work.forEach((g, i) => out.push({ g, parts: i === 0 ? [en ? 'OFFICE' : 'ОФИС'] : cycle[(i - 1) % cycle.length], col: neonOf(i === 0 ? 1 : i + 1), flick: i === 2 }));
      groups.filter((g) => !g.y && g.x1 <= xl).forEach((g) => out.push({ g, parts: ['cup', en ? 'COFFEE' : 'КОФЕ'], col: NEON[0] }));
      groups.filter((g) => g.y && g.d.some((d) => d.img === 'CERT')).forEach((g) => out.push({ g, parts: [en ? 'ON AIR' : 'ЭФИР'], col: NEON[0], live: 'meet' }));
      out.forEach((s) => {
        const rows = bitmap(s.parts), w = rows[0].length + 2, h = rows.length + 2, cx = Math.round((s.g.x0 + s.g.x1) / 2);
        s.x = cx - (w >> 1); s.y = s.g.y ? s.g.yy + 4 : 9 - (h >> 1);
        s.w = w; s.h = h; s.rows = rows; s.tube = tube(rows, s.col); s.dimTube = tube(rows, s.col, true);
        if (s.live || s.flick) { const pad = 8, src = cv(w + 2 * pad, h + 2 * pad); src.getContext('2d').drawImage(s.tube, pad, pad); s.glow = blurOf(src, 2); s.pad = pad; }
      });
      thc.signs = out;
      return out;
    }
    function neonBake(g) {
      const signs = neonSigns(), src = cv(scene.w, scene.h), e = src.getContext('2d');
      const line = (c, x, y, w, h, a) => { e.fillStyle = 'rgba(' + c + ',' + (a == null ? 1 : a) + ')'; e.fillRect(x, y, w, h); g.fillStyle = 'rgba(' + c + ',' + (a == null ? 1 : a) + ')'; g.fillRect(x, y, w, h); };
      // a strip of light along the foot of every wall
      scene.walls.forEach((w) => { const c = w.key === 'WALL' ? NEON[1] : w.key === 'WALL_KITCHEN' ? NEON[0] : w.key === 'WALL_LOUNGE' ? NEON[2] : NEON[3]; line(c, w.x + 2, w.y + 28, w.w - 4, 1, 0.5); });
      // the rugs' edges in their team's colour
      scene.rugs.forEach((r) => { const c = rugOf(r.key)[1], x = Math.round(r.x) + 1, y = Math.round(r.y) + 1, w = Math.round(r.w) - 2, h = Math.round(r.h) - 2;
        e.strokeStyle = c; e.globalAlpha = 0.55; e.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1); e.globalAlpha = 1; });
      // reflections in the wet floor under the windows and the signs: broken lines that fade
      const reflect = (x0, w, c, a, seed) => { for (let y = 34, j = 0; y < 76; y += 2, j++) { const k = 1 - (y - 34) / 42, dx = Math.round(Math.sin(y * 1.7 + seed) * 1.5); line(c, x0 + dx + j % 2, y, Math.max(2, w - (j % 3)), 1, (a * k * k).toFixed(3)); } };
      scene.windows.forEach((w, i) => { if (w.x > scene.vwalls[0].x && w.x < scene.vwalls[2].x) reflect(w.x + 4, 24, '150,90,255', 0.22, i); });
      signs.forEach((s, i) => { if (!s.g.y) reflect(s.x + 1, s.w - 2, s.col, 0.3, i * 3 + 1); });
      // puddles on the work floor where nothing stands
      const fl = scene.floors.find((f) => f.kind === 'work');
      if (fl && scene.blocked) for (let ty = 3; ty < scene.gh - 1; ty++) for (let tx = 1; tx < scene.gw - 1; tx++) {
        const x = tx * T, y = ty * T;
        if (x < fl.x || x + T > fl.x + fl.w || scene.blocked[ty * scene.gw + tx] || rnd(tx * 17, ty * 29) > 0.05 || scene.rugs.some((r) => x + 8 > r.x && x + 8 < r.x + r.w && y + 8 > r.y && y + 8 < r.y + r.h)) continue;
        g.fillStyle = '#0c0d1e'; g.fillRect(x + 2, y + 7, 12, 3); g.fillRect(x + 4, y + 6, 8, 5);
        line(neonOf(tx + ty), x + 5, y + 8, 4, 1, 0.7);
      }
      // the signs: their tubes on the wall (a broken or a live one dim until it lights), their light in the glow
      signs.forEach((s) => { g.drawImage(s.live || s.flick ? s.dimTube : s.tube, s.x, s.y); if (!s.live && !s.flick) { e.globalAlpha = 0.6; e.drawImage(s.tube, s.x, s.y); e.globalAlpha = 1; } });
      // the server room's floor: a grid of cold little lights
      thc.src = src;
      const soft = blurOf(src, 2), wide = blurOf(src, 4), em = cv(scene.w, scene.h), m = em.getContext('2d');
      m.globalCompositeOperation = 'lighter'; m.drawImage(soft, 0, 0); m.globalAlpha = 0.25; m.drawImage(wide, 0, 0); m.globalAlpha = 1;   // the wide blur was a veil
      thc.emit = em;
    }
    function signOn(s, t) {
      if (s.live === 'meet') return scene.meet.some((m) => m.taken);
      if (s.flick) { if (reduce) return true; const c = (t * 0.11 + 0.3) % 1; return !(c > 0.9 && Math.floor(t * 17) % 3 !== 0); }   // a tube that stutters now and then
      return true;
    }
    function neonPano(L, h) {                                               // towers at night in the rain: lit windows, a few signs, a magenta haze
      const W = scene.w, c = cv(W, 16), g = c.getContext('2d');
      const gr = g.createLinearGradient(0, 0, 0, 16); gr.addColorStop(0, '#0a0722'); gr.addColorStop(0.55, '#2a0f4e'); gr.addColorStop(1, '#7a1d78'); g.fillStyle = gr; g.fillRect(0, 0, W, 16);
      const lights = ['#6ff6ff', '#ff7ad8', '#b98cff', '#ffd98a'];
      [['#1d1540', 6, 8, 6, 91, 0.34], ['#110b28', 3, 6, 9, 92, 0.42]].forEach(([col, hmin, hvar, wmin, seed, dens]) => {
        for (let x = -3; x < W;) {
          const bw = wmin + Math.floor(rnd(x, seed) * 10), bh = hmin + Math.floor(rnd(x, seed + 1) * hvar) + (seed === 92 ? 1 : 4);
          g.fillStyle = col; g.fillRect(x, 16 - bh, bw - 1, bh);
          for (let wy = 16 - bh + 1; wy < 16; wy += 2) for (let wx = x + 1; wx < x + bw - 2; wx += 2) if (rnd(wx, wy + seed) < dens) { g.fillStyle = lights[Math.floor(rnd(wy, wx) * lights.length)]; g.globalAlpha = 0.6 + rnd(wx + 1, wy) * 0.4; g.fillRect(wx, wy, 1, 1); g.globalAlpha = 1; }
          if (seed === 92 && rnd(x, 7) < 0.3) { g.fillStyle = lights[Math.floor(rnd(x, 8) * 3)]; g.fillRect(x + 1, 16 - bh + 1, Math.min(bw - 3, 3 + Math.floor(rnd(x, 9) * 3)), 1); }   // a sign on its roof
          if (seed === 91 && rnd(x, 5) < 0.35) { g.fillStyle = '#ff3b5c'; g.fillRect(x + (bw >> 1), 16 - bh - 1, 1, 1); }   // a light on the mast
          x += bw + (seed === 92 ? 3 + Math.floor(rnd(x, 5) * 8) : 0);
        }
      });
      g.fillStyle = 'rgba(255,80,200,.35)'; g.fillRect(0, 15, W, 1);
      return c;
    }

    const THEMES = {
      cozy: { id: 'cozy' },
      neon: {
        id: 'neon', rain: true, grain: false, voidCol: '#07060f', vig: '10,4,26', peopleOnTop: true, rim: '#6fe8ff',
        pal: { line: '#06050d', top: '#2a2546', frame: '#2a2644', sill: '#332d52', sillLo: '#1d1932', void: '#07060f', mat: '#1d1932', matHi: '#3c3068',
          glass: 'rgba(120,90,255,.5)', glassHi: 'rgba(210,190,255,.55)', shadow: 'rgba(0,0,12,.4)' },
        rugs: RUGS0.map(neonRamp),
        ui: { name: '#f3eeff', dim: '#b9a9dd', body: '#f3eeff', work: '#7dffb8', wait: '#ffb347', soft: '#8fdcff', home: '#e2c6ff', gold: '#ffd36a', plate: '#1d1632', ink: '#6fe8ff', frame: '#2a2048' },
        daylight: () => ({ amb: [226, 218, 252], top: '#07051a', bot: '#4a1458', dark: 0.74 }),   // night, but a room you can read
        floor(g, f) {
          if (f.kind === 'work') tiles(g, f, 16, '#16172d', '#181b33', '#0c0d1c', '#25284c', null);
          else if (f.kind === 'kitchen' || (f.kind === 'lounge' && f.x < scene.w / 2)) checker(g, f.x, f.y, f.w, f.h, '#1c1934', '#231e40');
          else if (f.kind === 'server') tiles(g, f, 16, '#121823', null, '#0a0e15', '#1e2838', '#2c7a92');
          else speckle(g, f, f.kind === 'lounge' ? '#1f1531' : '#141a31', f.kind === 'lounge' ? ['#2a1c40', '#170f26'] : ['#1b2342', '#0f1425'], 0.22, 3);
          return true;
        },
        wall(g, w) {
          const x = w.x, y = w.y, W = w.w;
          g.fillStyle = '#0a0916'; g.fillRect(x, y, W, 4);
          g.fillStyle = '#1c1835'; g.fillRect(x, y + 4, W, 25);
          g.fillStyle = '#16122b'; for (let xx = x + 8; xx < x + W; xx += 16) g.fillRect(xx, y + 4, 1, 25);
          g.fillStyle = '#25204a'; g.fillRect(x, y + 4, W, 1);
          g.fillStyle = '#0d0b1a'; g.fillRect(x, y + 29, W, 3);
          return true;
        },
        rug(g, r) {
          const c = rugOf(r.key), x = Math.round(r.x), y = Math.round(r.y), w = Math.round(r.w), h = Math.round(r.h);
          g.fillStyle = 'rgba(0,0,10,.35)'; g.fillRect(x + 1, y + h, w, 2);
          g.fillStyle = mixHex('#110e21', c[0], 0.22); g.fillRect(x, y, w, h);
          g.fillStyle = c[1]; g.fillRect(x + 1, y + 1, w - 2, 1); g.fillRect(x + 1, y + h - 2, w - 2, 1); g.fillRect(x + 1, y + 1, 1, h - 2); g.fillRect(x + w - 2, y + 1, 1, h - 2);
          g.fillStyle = mixHex('#110e21', c[0], 0.35); for (let yy = y + 6; yy < y + h - 5; yy += 6) for (let xx = x + 6 + ((yy / 6) % 2) * 3; xx < x + w - 5; xx += 6) g.fillRect(xx, yy, 1, 1);
          return true;
        },
        hideDeco: (d) => neonSigns().some((s) => s.g.d.indexOf(d) >= 0),
        bake: (g) => neonBake(g),
        pano: neonPano,
        window(w, i, t) {                                                     // rain in the pane, drops sliding on the glass, now and then a light across the sky
          if (cal().fall === 'snow') return;                                  // in winter it snows instead
          ctx.fillStyle = 'rgba(175,200,255,.55)';
          for (let j = 0; j < 9; j++) {
            const ph = rnd(i * 31 + j, 7), yy = reduce ? ph * 15 : (t * (26 + (j % 3) * 7) + ph * 15) % 15;
            const x = w.x + 3 + Math.floor((ph * 26 + yy * 0.4) % 26), y = 6 + Math.floor(yy);
            ctx.fillRect(x, y, 1, Math.min(2, 22 - y));
          }
          ctx.fillStyle = 'rgba(215,228,255,.6)';
          for (let j = 0; j < 3; j++) { const ph = rnd(i * 5 + j, 99), y = 7 + Math.floor(reduce ? ph * 13 : (t * (0.5 + ph) + ph * 13) % 14); ctx.fillRect(w.x + 4 + Math.floor(ph * 24), y, 1, 1); }
          const cyc = (t * 0.05 + i * 0.37) % 1;
          if (!reduce && cyc < 0.2) { const x = w.x + 3 + Math.floor(cyc / 0.2 * 25), y = 8 + (i % 3); ctx.fillStyle = '#fff3d0'; ctx.fillRect(x, y, 2, 1); ctx.fillStyle = '#ff4a6a'; ctx.fillRect(x - 1, y, 1, 1); }
        },
        pendant(l, i) {                                                        // a ring of light on a cord
          const x = l.x, y = l.y, c = neonOf(i);
          ctx.fillStyle = 'rgba(8,6,16,.85)'; ctx.fillRect(x, y - 26, 1, 24);
          ctx.fillStyle = 'rgb(' + c + ')'; ctx.fillRect(x - 4, y - 2, 9, 1); ctx.fillRect(x - 4, y + 2, 9, 1); ctx.fillRect(x - 5, y - 1, 1, 3); ctx.fillRect(x + 5, y - 1, 1, 3);
          ctx.fillStyle = '#ffffff'; ctx.fillRect(x - 3, y - 2, 3, 1); ctx.fillRect(x + 1, y + 2, 3, 1);
        },
        floorLamp(l, i) {                                                      // a standing tube
          const x = l.x, f = l.foot, c = neonOf(i + 1);
          ctx.fillStyle = 'rgba(0,0,10,.4)'; ctx.fillRect(x - 4, f - 1, 9, 2);
          ctx.fillStyle = '#0c0a18'; ctx.fillRect(x - 3, f - 3, 7, 3);
          ctx.fillStyle = 'rgb(' + c + ')'; ctx.fillRect(x - 1, f - 28, 3, 25);
          ctx.fillStyle = '#ffffff'; ctx.fillRect(x, f - 27, 1, 23);
        },
        lit: { zone: '120,80,220', server: '60,200,255', lamp: (s) => neonOf(hash(s.zone) + s.slot), mon: (o) => neonOf(hash(o.id) % 2), win: '150,90,255', fire: '255,150,60', fish: '60,220,255',
          pend: (l, i) => neonOf(i), pendCore: (l, i) => neonOf(i), floor: (l, i) => neonOf(i + 1) },
        glows(glow, k, kl, t) {                                                // the baked light of signs, strips and reflections; live signs when on
          if (thc.src) { lc.drawImage(thc.src, 0, 0); lc.drawImage(thc.emit, 0, 0); }
          lc.fillStyle = 'rgba(200,190,255,.6)'; scene.windows.forEach((w) => lc.fillRect(w.x + 3, 6, 26, 16));
          (thc.signs || []).forEach((s) => { if ((s.live || s.flick) && signOn(s, t)) glow(s.x + s.w / 2, s.y + s.h / 2, s.w * 0.9, s.col, 0.9); });
        },
        warm: { grade: '150,70,255', a0: 0.02, a1: 0, k: 0.8, lamp: (s) => neonOf(hash(s.zone) + s.slot), pend: (l, i) => neonOf(i), floor: (l, i) => neonOf(i + 1) },
        emit(t) {                                                              // the glow over everything: signs, strips, the rugs' edges, the floor
          if (!thc.emit) return;
          ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.imageSmoothingEnabled = true;
          ctx.globalAlpha = 0.3 + (reduce ? 0 : 0.03 * Math.sin(t * 1.3)); ctx.drawImage(thc.emit, 0, 0);
          ctx.globalAlpha = 1;
          (thc.signs || []).forEach((s) => {
            const on = signOn(s, t);
            if ((s.live || s.flick) && on) { ctx.imageSmoothingEnabled = true; ctx.drawImage(s.glow, s.x - s.pad, s.y - s.pad); }
            ctx.imageSmoothingEnabled = false; ctx.globalCompositeOperation = 'source-over';
            if (on) ctx.drawImage(s.tube, s.x, s.y);                           // the letters stay sharp over their glow
            ctx.globalCompositeOperation = 'lighter';
          });
          ctx.restore();
        },
      },
      mainframe: {
        id: 'mainframe', vig: '40,24,10', voidCol: '#1c120a',
        pal: { line: '#3a2e22', top: '#e9dfc9', frame: '#eee6d4', sill: '#f3ead8', sillLo: '#d2c6ad', void: '#24160c', mat: '#8a5a2b', matHi: '#b07a3a', glass: 'rgba(200,220,205,.7)' },
        rugs: ['#c99a2e', '#7d8a3a', '#c0622a', '#9a4426', '#3f7f78', '#d9a63c', '#7a5232', '#6f6a35', '#c24a32', '#8f9a6a', '#b88a5a'].map(ramp),
        floor(g, f) {
          if (f.kind === 'work') tiles(g, f, 16, '#d6cfbd', '#d2cab7', '#a39a86', '#e8e2d2', '#b0a792');
          else if (f.kind === 'server') tiles(g, f, 16, '#c4c8c4', null, '#959a96', '#d8dbd6', '#a2a7a2');
          else if (f.kind === 'kitchen' || (f.kind === 'lounge' && f.x < scene.w / 2)) checker(g, f.x, f.y, f.w, f.h, '#e3a03c', '#f1e0bd');
          else if (f.kind === 'lounge') speckle(g, f, '#b4652a', ['#c97a36', '#9a5422', '#d48a44'], 0.35, 5);
          else speckle(g, f, '#6e4a2e', ['#7e573a', '#5f3f26'], 0.3, 7);
          return true;
        },
        wall(g, w) {                                                           // cream, a band of 1970s stripes, wood panelling below
          const x = w.x, y = w.y, W = w.w;
          g.fillStyle = '#4a3020'; g.fillRect(x, y, W, 4);
          g.fillStyle = '#efe3c8'; g.fillRect(x, y + 4, W, 13);
          g.fillStyle = '#8a4a22'; g.fillRect(x, y + 9, W, 2); g.fillStyle = '#d4742c'; g.fillRect(x, y + 11, W, 2); g.fillStyle = '#e3a83c'; g.fillRect(x, y + 13, W, 2);
          g.fillStyle = '#7a4f2c'; g.fillRect(x, y + 17, W, 12);
          g.fillStyle = '#64401f'; for (let xx = x + 2; xx < x + W; xx += 5) g.fillRect(xx, y + 17, 1, 12);
          g.fillStyle = '#8c5f38'; g.fillRect(x, y + 17, W, 1);
          g.fillStyle = '#3e2716'; g.fillRect(x, y + 29, W, 3);
          return true;
        },
        monitor: { ink: '#3a2e22', body: '#e4d8bc', hi: '#f4ecd8', shade: '#c4b48f', back: '#d6c9a8', backLo: '#a8986f', led: '#ff6a3a',
          scr: { bg: '#04140a', term: '#04140a', off: '#1d201b', offHi: '#2e322b', edge: '#3a2e22', code: ['#58f07a', '#2fbf55', '#9dffb4', '#46d86a'], run: ['#9dffb4', '#e6ffe9'],
            cursor: '#c8ffd8', page: '#06200f', title: '#2fbf55', text: '#46d86a', link: '#b5ffc6', bar: '#9dffb4' } },
        obj: (o, t) => (o.anim === 'server' ? tapeDrive(o, t) : o.anim === 'wall' ? lampConsole(o, t) : false),
        pendant(l) {                                                           // an orange glass dome
          const x = l.x, y = l.y, R = (c, xx, yy, w, h) => { ctx.fillStyle = c; ctx.fillRect(x + xx, y + yy, w, h); };
          ctx.fillStyle = 'rgba(40,24,14,.5)'; ctx.fillRect(x, y - 26, 1, 22);
          R('#5a2e12', -3, -5, 7, 1); R('#5a2e12', -5, -4, 11, 1); R('#5a2e12', -6, -3, 13, 5);
          R('#d4742c', -5, -3, 11, 4); R('#f0a050', -4, -4, 5, 1); R('#f0a050', -5, -3, 3, 2); R('#a8531e', -5, 0, 11, 1);
          R('#fff1b8', -3, 1, 7, 1); R('#fff1b8', -1, 2, 3, 1);
        },
        lit: { zone: '255,226,180', server: '255,226,170', lamp: '255,196,120', mon: '90,255,140', win: '170,180,230', fire: '255,150,60', fish: '90,210,255', pend: '255,170,90', pendCore: '255,214,150', floor: '255,184,100' },
        warm: { grade: '255,170,95', a0: 0.22, a1: 0.1, lamp: '255,210,150', pend: '255,190,120', floor: '255,214,150' },
      },
      cubicles: {
        id: 'cubicles', vig: '12,16,22', voidCol: '#14171c',
        pal: { line: '#3a3d44', top: '#d9dce0', frame: '#d4d7db', sill: '#e6e8ea', sillLo: '#b9bdc2', void: '#15181d', mat: '#4a4e56', matHi: '#6a707a', glass: 'rgba(190,215,230,.7)' },
        rugs: ['#2f7d7a', '#8a5a78', '#34507f', '#3f6b4a', '#7d3346', '#5d6f86', '#b8953e', '#6a4a7a', '#4f8f8f', '#9a5040', '#6f7f95'].map(ramp),
        floor(g, f) {
          if (f.kind === 'work') carpetTiles(g, f, '#5b6574', '#56606f', ['#525c6a', '#4a5361', '#6b7584']);
          else if (f.kind === 'server') tiles(g, f, 16, '#a4a9b0', null, '#80868e', '#b9bdc3', '#8f959c');
          else if (f.kind === 'kitchen' || (f.kind === 'lounge' && f.x < scene.w / 2)) speckleTiles(g, f);
          else if (f.kind === 'lounge') speckle(g, f, '#2f6f73', ['#3a7d81', '#28605f'], 0.28, 9);
          else speckle(g, f, '#6b3040', ['#7a3a4c', '#5c2836'], 0.28, 11);
          return true;
        },
        wall(g, w) {                                                           // putty wallpaper, a mauve and teal chair rail
          const x = w.x, y = w.y, W = w.w;
          g.fillStyle = '#575c66'; g.fillRect(x, y, W, 4);
          g.fillStyle = '#dcd7ca'; g.fillRect(x, y + 4, W, 15);
          g.fillStyle = '#d3cebf'; for (let xx = x + 1; xx < x + W; xx += 3) g.fillRect(xx, y + 4, 1, 15);
          g.fillStyle = '#7a3b4a'; g.fillRect(x, y + 19, W, 2); g.fillStyle = '#5d9a96'; g.fillRect(x, y + 21, W, 1);
          g.fillStyle = '#cfcabd'; g.fillRect(x, y + 22, W, 7);
          g.fillStyle = '#575c66'; g.fillRect(x, y + 29, W, 3);
          return true;
        },
        window(w) {                                                            // blinds, half down
          ctx.fillStyle = '#dfe2e5'; for (let y = 6; y < 15; y += 2) ctx.fillRect(w.x + 3, y, 26, 1);
          ctx.fillStyle = '#aeb3b9'; ctx.fillRect(w.x + 3, 15, 26, 1); ctx.fillRect(w.x + 26, 15, 1, 4);
        },
        monitor: { ink: '#3c3a36', body: '#d9d1bd', hi: '#ece6d6', shade: '#b3aa92', back: '#cfc6b0', backLo: '#a59c86', led: '#5fe35f',
          scr: { bg: '#10239a', term: '#050505', off: '#232828', offHi: '#3a4242', edge: '#3c3a36', code: ['#ffffff', '#ffff66', '#66ffff', '#c0c0c0'], run: ['#c0c0c0', '#ffffff'],
            cursor: '#e0e0e0', page: '#f2f2f2', title: '#1a2a8c', text: '#707070', link: '#2338d8', bar: '#ffff66' } },
        partition: cubPartition, divider: cubDivider,
        items(items) { scene.desks.forEach((d) => items.push({ y: d.y - 6, f: () => cubBack(d) })); },
        pendant(l) {                                                           // a fluorescent fixture on two cords
          const x = l.x, y = l.y, R = (c, xx, yy, w, h) => { ctx.fillStyle = c; ctx.fillRect(x + xx, y + yy, w, h); };
          ctx.fillStyle = 'rgba(40,44,50,.5)'; ctx.fillRect(x - 6, y - 26, 1, 24); ctx.fillRect(x + 6, y - 26, 1, 24);
          R('#5a5e66', -9, -3, 19, 3); R('#c8ccd2', -9, -3, 19, 1); R('#f4f8ff', -8, 0, 17, 1);
        },
        floorLamp(l) {                                                         // a halogen uplighter
          const x = l.x, f = l.foot, R = (c, xx, yy, w, h) => { ctx.fillStyle = c; ctx.fillRect(x + xx, f + yy, w, h); };
          ctx.fillStyle = 'rgba(20,24,30,.3)'; ctx.fillRect(x - 4, f - 1, 9, 2);
          R('#2e2e32', -3, -2, 7, 2); R('#3c3c42', 0, -27, 1, 25); R('#3c3c42', -4, -30, 9, 3); R('#55555c', -4, -30, 9, 1); R('#fff6dc', -3, -31, 7, 1);
        },
        lit: { zone: '235,245,255', server: '170,200,255', lamp: '240,245,255', mon: '120,150,255', win: '170,190,240', fire: '255,150,60', fish: '90,210,255', pend: '235,245,255', pendCore: '250,252,255', floor: '255,240,210' },
        warm: { grade: '190,225,235', a0: 0.12, a1: 0.06, lamp: '235,245,255', pend: '235,245,255', floor: '255,240,210' },
      },
    };
    Object.keys(GRADES).forEach((id) => { if (THEMES[id] && id !== 'neon') THEMES[id].grade = eraGrade(GRADES[id].body); });
    TH = THEMES.cozy;

    // the jump between eras: the picture tears into bands that slide apart, a cold flash, a ring from the middle, and back
    let jcv = null;
    function jumpFx() {
      const j = TS.jump;
      if (!j) return;
      const p = Math.max(0, Math.min(1, (themeClock() - j.t0) / j.dur)), sw = 0.42, a = p < sw ? p / sw : (1 - p) / (1 - sw);
      ctx = ctx0; ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (!reduce && j.dur > 500) {
        if (!jcv || jcv.width !== vw || jcv.height !== vh) jcv = cv(vw, vh);
        const g = jcv.getContext('2d'); g.clearRect(0, 0, vw, vh); g.drawImage(canvas, 0, 0);
        const n = 12, bh = Math.ceil(vh / n), tick = Math.floor(p * 20);
        for (let b = 0; b < n; b++) { const off = Math.round(Math.sin(b * 12.9898 + tick * 3.1) * vw * 0.1 * a * Math.sqrt(a)); if (off) ctx.drawImage(jcv, 0, b * bh, vw, bh, off, b * bh, vw, bh); }
        ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.18 * a;
        ctx.drawImage(jcv, Math.round(vw * 0.008 * a), 0); ctx.drawImage(jcv, -Math.round(vw * 0.008 * a), 0); ctx.restore();
        const r = Math.hypot(vw, vh) * 0.5 * (p < sw ? 1 - p / sw : (p - sw) / (1 - sw));
        ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.strokeStyle = 'rgba(150,215,255,' + (0.5 * a).toFixed(3) + ')'; ctx.lineWidth = Math.max(2, vh * 0.012);
        ctx.beginPath(); ctx.arc(vw / 2, vh / 2, Math.max(1, r), 0, Math.PI * 2); ctx.stroke(); ctx.restore();
      }
      ctx.fillStyle = 'rgba(232,240,255,' + (Math.pow(a, 2.2) * 0.9).toFixed(3) + ')'; ctx.fillRect(0, 0, vw, vh);
    }


    function planks(g, x0, y0, w, h, tone) {                                 // a wooden floor, staggered planks (no asset set)
      g.save(); g.beginPath(); g.rect(x0, y0, w, h); g.clip();
      for (let y = y0, r = 0; y < y0 + h; y += 8, r++) {
        let x = x0 - Math.floor(rnd(r, 7) * 40);
        while (x < x0 + w) {
          const len = 32 + Math.floor(rnd(r, x + 999) * 4) * 8;
          g.fillStyle = PAL.planks[Math.floor(rnd(x, r) * PAL.planks.length)]; g.fillRect(x, y, len, 8);
          if (tone) { g.fillStyle = tone; g.fillRect(x, y, len, 8); }
          g.fillStyle = PAL.seamHi; g.fillRect(x, y + 1, len, 1);
          g.fillStyle = PAL.seam; g.fillRect(x, y, len, 1); g.fillRect(x + len - 1, y, 1, 8);
          x += len;
        }
      }
      g.restore();
    }
    function checker(g, x0, y0, w, h, a, b) { for (let y = y0; y < y0 + h; y += 8) for (let x = x0; x < x0 + w; x += 8) { g.fillStyle = ((x - x0 + y - y0) / 8) % 2 ? a : b; g.fillRect(x, y, Math.min(8, x0 + w - x), Math.min(8, y0 + h - y)); } }
    function wallFace(g, key, x, y, w) {                                       // a 32 px wall face: the set's wallpaper, or a drawn one
      if (imgs[key] || imgs.WALL) {
        g.save(); g.translate(0, y); g.fillStyle = g.createPattern(imgs[key] || imgs.WALL, 'repeat'); g.fillRect(x, 0, w, 2 * T); g.restore(); return;
      }
      g.fillStyle = PAL.cap; g.fillRect(x, y, w, 4);
      g.fillStyle = PAL.wall; g.fillRect(x, y + 4, w, 16);
      for (let xx = x; xx < x + w; xx += 6) { g.fillStyle = PAL.wallStripe; g.fillRect(xx, y + 4, 2, 16); }
      g.fillStyle = PAL.wainsHi; g.fillRect(x, y + 20, w, 2);
      g.fillStyle = PAL.wains; g.fillRect(x, y + 22, w, 7);
      g.fillStyle = PAL.base; g.fillRect(x, y + 29, w, 3);
    }
    function rug(g, r) {
      const [m, d, l] = rugOf(r.key), x = Math.round(r.x), y = Math.round(r.y), w = Math.round(r.w), h = Math.round(r.h);
      g.fillStyle = 'rgba(60,30,10,.25)'; g.fillRect(x + 1, y + h, w, 2);
      g.fillStyle = d; g.fillRect(x, y, w, h);
      g.fillStyle = m; g.fillRect(x + 2, y + 2, w - 4, h - 4);
      g.fillStyle = l; g.fillRect(x + 4, y + 4, w - 8, 1); g.fillRect(x + 4, y + h - 5, w - 8, 1); g.fillRect(x + 4, y + 4, 1, h - 8); g.fillRect(x + w - 5, y + 4, 1, h - 8);
      g.fillStyle = l + '55';
      for (let yy = y + 10; yy < y + h - 8; yy += 10) for (let xx = x + 10 + ((yy / 10) % 2) * 5; xx < x + w - 8; xx += 10) { g.fillRect(xx, yy, 2, 1); g.fillRect(xx - 1, yy + 1, 4, 1); g.fillRect(xx, yy + 2, 2, 1); }
      if (r.key === 'lounge' || r.key === 'kitchen') { g.fillStyle = l; for (let xx = x + 2; xx < x + w - 2; xx += 4) { g.fillRect(xx, y - 2, 1, 2); g.fillRect(xx, y + h, 1, 2); } }   // tassels
    }

    // the parts of the room that never move are painted once per layout into an offscreen canvas
    function renderBg() {
      const c = document.createElement('canvas'); c.width = scene.w; c.height = scene.h;
      const g = c.getContext('2d');
      g.fillStyle = PAL.void; g.fillRect(0, 0, scene.w, scene.h);
      scene.floors.forEach((f) => {
        if (TH.floor && TH.floor(g, f)) return;
        if (imgs[f.key]) { g.fillStyle = g.createPattern(imgs[f.key], 'repeat'); g.fillRect(f.x, f.y, f.w, f.h); }
        else if (f.kind === 'kitchen') checker(g, f.x, f.y, f.w, f.h, '#e9dcc4', '#d6c4a6');
        else if (f.kind === 'server') checker(g, f.x, f.y, f.w, f.h, '#4b5563', '#424a57');
        else planks(g, f.x, f.y, f.w, f.h, f.kind === 'work' ? null : f.kind === 'lounge' ? 'rgba(80,40,20,.18)' : 'rgba(40,20,10,.25)');
      });
      if (TH.grain !== false) floorGrain(g);
      scene.rugs.forEach((r) => { if (!(TH.rug && TH.rug(g, r))) rug(g, r); });
      bakeShadows(g);
      scene.walls.forEach((w) => {
        if (w.cap) { g.fillStyle = PAL.line; g.fillRect(w.x, w.y - 6, w.w, 7); g.fillStyle = PAL.top; g.fillRect(w.x, w.y - 5, w.w, 4); }   // the top of an inner wall
        if (!(TH.wall && TH.wall(g, w))) wallFace(g, w.key, w.x, w.y, w.w);
        g.fillStyle = 'rgba(40,20,10,.22)'; g.fillRect(w.x, w.y + 2 * T, w.w, 3);                // its shadow on the floor
      });
      // windows: a white frame, the sill; the view is painted every frame
      scene.windows.forEach((w) => {
        g.fillStyle = 'rgba(40,20,10,.25)'; g.fillRect(w.x + 1, 4, 32, 22);
        g.fillStyle = PAL.line; g.fillRect(w.x - 1, 2, 34, 23);
        g.fillStyle = PAL.frame; g.fillRect(w.x, 3, 32, 21);
        g.fillStyle = PAL.line; g.fillRect(w.x + 2, 5, 28, 18);
        g.fillStyle = PAL.line; g.fillRect(w.x - 2, 23, 36, 4); g.fillStyle = PAL.sill; g.fillRect(w.x - 1, 23, 34, 2); g.fillStyle = PAL.sillLo; g.fillRect(w.x - 1, 25, 34, 1);
      });
      scene.wallDeco.forEach((d) => { if (d.img && imgs[d.img] && !(TH.hideDeco && TH.hideDeco(d))) g.drawImage(imgs[d.img], d.x, d.y); });
      // inner walls seen from above: a pale strip with dark edges; glass in front of the server and meeting rooms; gaps for doors
      scene.vwalls.forEach((v) => {
        for (let y = v.y0; y < v.y1; y += 2) {
          const ty = Math.floor(y / T);
          if (v.doors.some((d) => d.indexOf(ty) >= 0)) continue;
          if (v.glass) { g.fillStyle = PAL.line; g.fillRect(v.x - 3, y, 1, 2); g.fillRect(v.x + 2, y, 1, 2); g.fillStyle = PAL.glass; g.fillRect(v.x - 2, y, 4, 2); g.fillStyle = PAL.glassHi; g.fillRect(v.x - 1, y, 1, 2); }
          else { g.fillStyle = PAL.line; g.fillRect(v.x - 4, y, 8, 2); g.fillStyle = PAL.top; g.fillRect(v.x - 3, y, 6, 2); }
        }
        v.doors.forEach((d) => { const y0 = d[0] * T, y1 = (d[d.length - 1] + 1) * T; g.fillStyle = PAL.line; g.fillRect(v.x - 4, y0 - 2, 8, 2); g.fillRect(v.x - 4, y1, 8, 2); });
        if (v.glass) for (let y = v.y0 + 2 * T; y < v.y1; y += 2 * T) { const ty = Math.floor(y / T); if (!v.doors.some((d) => d.indexOf(ty) >= 0)) { g.fillStyle = PAL.line; g.fillRect(v.x - 3, y, 6, 2); } }
      });
      // the outer walls and the front door with its mat
      const dx = scene.door.x;
      g.fillStyle = PAL.line; g.fillRect(0, 0, 5, scene.h); g.fillRect(scene.w - 5, 0, 5, scene.h);
      g.fillRect(0, scene.h - 7, dx - 16, 7); g.fillRect(dx + 16, scene.h - 7, scene.w - dx - 16, 7);
      g.fillStyle = PAL.top; g.fillRect(1, 0, 3, scene.h - 1); g.fillRect(scene.w - 4, 0, 3, scene.h - 1);
      g.fillRect(1, scene.h - 6, dx - 18, 4); g.fillRect(dx + 17, scene.h - 6, scene.w - dx - 18, 4);
      g.fillStyle = PAL.mat; g.fillRect(dx - 14, scene.h - 14, 28, 10);
      g.fillStyle = PAL.matHi; for (let i = 0; i < 6; i++) g.fillRect(dx - 12 + i * 4, scene.h - 13, 2, 8);
      if (TH.bake) TH.bake(g);
      return c;
    }

    // the view through the windows: one panorama of sky, sun or moon, a far city and trees, cut into the window panes
    let pano = null, panoKey = '';
    // the season's leaves outside, dark to light: fresh green with blossom in spring, deep green in summer, three autumns, a
    // winter evergreen under its snow
    const LEAVES = { spring: [['#6fb04e', '#8cc463', '#b8e08a']], summer: [['#3f7f36', '#4f9a3e', '#7cc463']],
      autumn: [['#a8501e', '#d9782e', '#f0a850'], ['#8f2e1e', '#c4462a', '#e8784a'], ['#a8781e', '#e0b23a', '#f6d870']], winter: [['#2a4a3a', '#3a5a48', '#5a7868']] };
    function seasonLeaves(f, W, s) {                                        // the set's green bushes moved to the season's leaves, by their light
      if (s === 'summer') return;
      const im = f.getImageData(0, 0, W, 16), d = im.data, hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
      const ramps = LEAVES[s].map((r) => r.map(hex));
      for (let x = 0; x < W; x++) {
        const rp = ramps[Math.floor(rnd(Math.floor(x / 14), 41) * ramps.length)];
        for (let y = 0; y < 16; y++) {
          const i = (y * W + x) * 4; if (d[i + 3] < 100 || d[i + 1] < d[i] || d[i + 1] < d[i + 2]) continue;   // only the green of the leaves
          const l = Math.max(0, Math.min(1, (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 - 50) / 150)), a = l < 0.5 ? rp[0] : rp[1], b = l < 0.5 ? rp[1] : rp[2], k = l < 0.5 ? l * 2 : l * 2 - 1;
          for (let j = 0; j < 3; j++) d[i + j] = Math.round(a[j] + (b[j] - a[j]) * k);
          if (s === 'spring' && y < 13 && rnd(x * 7 + y, 43) < 0.09) { d[i] = 246; d[i + 1] = rnd(x, y + 44) < 0.5 ? 182 : 230; d[i + 2] = 212; }   // blossom
        }
      }
      f.putImageData(im, 0, 0);
    }
    function buildPano(L, h) {
      const W = scene.w, c = document.createElement('canvas'); c.width = W; c.height = 16;
      const g = c.getContext('2d'), night = L.dark;
      const gr = g.createLinearGradient(0, 0, 0, 16); gr.addColorStop(0, L.top); gr.addColorStop(1, L.bot); g.fillStyle = gr; g.fillRect(0, 0, W, 16);
      if (night > 0.45) for (let i = 0; i < W / 5; i++) if (rnd(i, 3) > 0.45) { g.fillStyle = 'rgba(255,250,220,' + (0.35 + rnd(i, 9) * 0.65).toFixed(2) + ')'; g.fillRect(Math.floor(rnd(i, 1) * W), Math.floor(rnd(i, 2) * 9), 1, 1); }
      const day = h >= 6 && h <= 20.5, k = day ? (h - 6) / 14.5 : ((h + 24 - 20.5) % 24) / 9.5;
      const sx = Math.round(0.1 * W + k * 0.8 * W), sy = Math.round(11 - Math.sin(k * Math.PI) * 9);
      g.fillStyle = day ? 'rgba(255,240,170,.35)' : 'rgba(230,236,255,.25)'; g.fillRect(sx - 3, sy - 2, 7, 5); g.fillRect(sx - 2, sy - 3, 5, 7);
      g.fillStyle = day ? '#fff4c2' : '#eef2ff'; g.fillRect(sx - 2, sy - 1, 5, 3); g.fillRect(sx - 1, sy - 2, 3, 5);
      if (!day) { g.fillStyle = mixHex('#141b38', '#0f1630', 0.5); g.fillRect(sx + 1, sy - 1, 2, 2); }   // a crescent
      if (night < 0.5) { g.fillStyle = 'rgba(255,255,255,.75)'; for (let i = 0; i < W / 70; i++) { const cx = Math.floor(rnd(i, 77) * W), cy = 2 + Math.floor(rnd(i, 78) * 4); g.fillRect(cx, cy, 7, 2); g.fillRect(cx + 2, cy - 1, 4, 1); } }
      if (imgs.EXT_FACADE_1) { street(g, W, night); return c; }
      const far = mixHex('#a9b8cf', '#1d2440', night), near = mixHex('#7d8ca6', '#151b30', night);
      [[far, 5, 6, 6, 91], [near, 3, 5, 9, 92]].forEach(([col, hmin, hvar, wmin, seed]) => {
        for (let x = 0; x < W;) {
          const bw = wmin + Math.floor(rnd(x, seed) * 10), bh = hmin + Math.floor(rnd(x, seed + 1) * hvar) + (seed === 92 ? 2 : 4);
          g.fillStyle = col; g.fillRect(x, 16 - bh, bw - 1, bh);
          if (night > 0.35) { g.fillStyle = seed === 92 ? '#ffd98a' : '#e7c27a'; for (let wy = 16 - bh + 1; wy < 15; wy += 2) for (let wx = x + 1; wx < x + bw - 2; wx += 2) if (rnd(wx, wy + seed) > 0.62) g.fillRect(wx, wy, 1, 1); }
          else { g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(x, 16 - bh, 1, bh); }
          x += bw + (seed === 92 ? 4 + Math.floor(rnd(x, 5) * 8) : 0);
        }
      });
      const C = cal(), tc = cv(W, 16), tg = tc.getContext('2d'), trunk = mixHex('#6b4a2e', '#1a1410', night);
      for (let x = 3, i = 0; x < W; x += 10 + Math.floor(rnd(x, 7) * 12), i++) {            // the trees in the season's leaves
        const r = 3 + Math.floor(rnd(x, 8) * 3), cy = 15 - r, rp = LEAVES[C.season][i % LEAVES[C.season].length];
        tg.fillStyle = trunk; tg.fillRect(x, cy + r - 1, 1, 3);
        tg.fillStyle = mixHex(rp[0], '#1b2b22', night); for (let dy = -r; dy <= r; dy++) { const hw = Math.round(Math.sqrt(r * r - dy * dy)); tg.fillRect(x - hw, cy + dy, hw * 2 + 1, 1); }
        tg.fillStyle = mixHex(rp[2], '#24382b', night); tg.fillRect(x - 1, cy - r + 1, 2, 1); tg.fillRect(x - 2, cy - r + 2, 1, 1);
        if (C.season === 'spring' && night < 0.5) for (let j = 0; j < r * 2; j++) { tg.fillStyle = j % 3 ? '#f6b6d0' : '#fff0f6'; tg.fillRect(x - r + Math.floor(rnd(x + j, 31) * r * 2), cy - r + 1 + Math.floor(rnd(x, j + 32) * r * 1.6), 1, 1); }
      }
      if (C.season === 'winter') snowCaps(tg, W);
      g.drawImage(tc, 0, 0);
      g.fillStyle = C.season === 'winter' ? mixHex('#eef3fa', '#2a3048', night) : mixHex('#9a9a8a', '#202126', night); g.fillRect(0, 15, W, 1);
      return c;
    }
    function street(g, W, night) {                                          // the houses across the street and the bushes in front (Modern Exteriors)
      const fc = document.createElement('canvas'); fc.width = W; fc.height = 16;
      const f = fc.getContext('2d'), fac = ['EXT_FACADE_1', 'EXT_FACADE_2', 'EXT_FACADE_3'].map((k) => imgs[k]).filter(Boolean);
      for (let x = -6, i = 0; x < W; i++) { const im = fac[i % fac.length], top = 3 + (i % 3); f.drawImage(im, 0, 0, im.width, 16 - top, x, top, im.width, 16 - top); x += im.width + 8 + Math.floor(rnd(i, 4) * 12); }
      const bush = imgs.EXT_BUSH, C = cal(), wint = C.season === 'winter';
      if (wint) snowCaps(f, W);                                             // snow on the roofs in winter, then on the bushes in front
      let bf = f, bc = null;
      if (bush) { bc = document.createElement('canvas'); bc.width = W; bc.height = 16; bf = bc.getContext('2d'); }
      if (bush) for (let x = -8, i = 0; x < W; x += bush.width - 6 + Math.floor(rnd(i, 9) * 14), i++) bf.drawImage(bush, 0, 0, bush.width, 7, x, 9, bush.width, 7);
      if (bc) { seasonLeaves(bf, W, C.season); if (wint) snowCaps(bf, W); f.drawImage(bc, 0, 0); }
      if (night > 0.05) {
        f.globalCompositeOperation = 'source-atop'; f.fillStyle = 'rgba(14,18,44,' + (night * 0.8).toFixed(3) + ')'; f.fillRect(0, 0, W, 16);
        if (night > 0.35) { f.fillStyle = 'rgba(255,214,130,.9)'; for (let i = 0; i < W / 3; i++) if (rnd(i, 51) > 0.55) f.fillRect(Math.floor(rnd(i, 52) * W), 4 + Math.floor(rnd(i, 53) * 6), 2, 1); }
        f.globalCompositeOperation = 'source-over';
      }
      g.drawImage(fc, 0, 0);
    }
    // Seasons and holidays by the office's date, all drawn in code, in every theme. OfficeView.date ('YYYY-MM-DD') or ?date= set
    // the date; OfficeView.season or ?season= force a season; ?holiday=a,b adds holidays; OfficeView.xmas or ?xmas=1 / 0 force
    // Christmas as before. The seasons as the calendar counts them in the north: winter December to February, spring March to May,
    // summer June to August, autumn September to November. The days are shorter in winter and longer in summer.
    // Holidays: Christmas, 1 December to 7 January (both Christmases): snow on the roofs and falling past the windows, a garland
    // of little lights over each window, the lounge's potted tree dressed with lights, a star and presents; New Year's Eve and
    // New Year's Day: fireworks at night; Valentine's Day: hearts; Lunar New Year (its day and the two after, from a table):
    // red lanterns; Easter (Western and Orthodox, Saturday to Monday): bunting and a basket of eggs; Programmers' Day, the
    // 256th day of the year: a garland that reads 100000000; Halloween, 25 to 31 October: orange and violet lights, bats at
    // night, a carved pumpkin with a candle. At dusk and at night the lights glow.
    // More days of the world: Women's Day (8 March), Pi Day (14 March), St Patrick's Day, April Fools' Day, Earth Day (22 April),
    // Diwali (Lakshmi Puja and two days each side, from a table) and Hanukkah (eight nights, the first candle the evening
    // before 25 Kislev, from a table). Days of Canada and the United States, by region: Groundhog Day, Mother's Day (the second
    // Sunday of May), Father's Day (the third Sunday of June), Canada Day, Independence Day, Thanksgiving (Canada: the second
    // Monday of October and the weekend before it; the United States: the fourth Thursday of November and the three days
    // after), Remembrance Day and Veterans Day (11 November, a poppy on each window, nothing else). The world's days are
    // always on; the region comes from the config's "holidays" (["world", "ca", "us"]), ?holidays=ca,us, or else the
    // browser's language (en-CA, fr-CA: Canada; en-US, es-US: the United States).
    const XMAS_BULBS = ['#ff5a4e', '#ffd35a', '#5ee07a', '#6ab8ff', '#ff8fd0'];
    const SEASONS = ['winter', 'spring', 'summer', 'autumn'], HOLIDAYS = ['xmas', 'newyear', 'valentine', 'lunar', 'easter', 'progday', 'halloween',
      'womensday', 'piday', 'stpatrick', 'aprilfools', 'earthday', 'diwali', 'hanukkah',
      'groundhog', 'mothersday', 'fathersday', 'canadaday', 'july4', 'thanksgiving', 'remembrance', 'veterans'];
    const REGIONS = ['world', 'ca', 'us'];
    // Lakshmi Puja, the main day of Diwali [month from 0, day] (Drik Panchang, New Delhi; read 2026-12-04); a city a day off
    // from it still falls inside the five days shown
    const DIWALI = { 2026: [10, 8], 2027: [9, 29], 2028: [9, 17], 2029: [10, 5], 2030: [9, 26], 2031: [10, 14], 2032: [10, 2], 2033: [9, 22], 2034: [10, 10], 2035: [9, 30] };
    // 25 Kislev, Hanukkah's first day [month from 0, day]; the Hebrew calendar is arithmetic, these match Hebcal
    const HANUKKAH = { 2026: [11, 5], 2027: [11, 25], 2028: [11, 13], 2029: [11, 2], 2030: [11, 21], 2031: [11, 10], 2032: [10, 28], 2033: [11, 17], 2034: [11, 7], 2035: [11, 26], 2036: [11, 14] };
    const nthDow = (y, m, dow, n) => 1 + ((dow - new Date(y, m, 1).getDay() + 7) % 7) + (n - 1) * 7;   // the day of the month of the nth weekday
    const LUNAR = { 2026: [1, 17], 2027: [1, 6], 2028: [0, 26], 2029: [1, 13], 2030: [1, 3], 2031: [0, 23], 2032: [1, 11], 2033: [0, 31], 2034: [1, 19], 2035: [1, 8], 2036: [0, 28] };
    const MID_DOY = { winter: 15, spring: 105, summer: 196, autumn: 288 };   // a forced season's day for the length of the day
    const dayNum = (d) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
    function easterOf(y, orth) {                                            // Easter Sunday: the Gregorian computus, or the Julian one moved to the civil date
      if (orth) { const a = y % 4, b = y % 7, c = y % 19, d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7, n = d + e + 114; return new Date(y, Math.floor(n / 31) - 1, (n % 31) + 1 + 13); }
      const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
      const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
      return new Date(y, Math.floor(n / 31) - 1, (n % 31) + 1);
    }
    function calendar(d, reg) {                                             // the season and the holidays of one date; reg: ['ca', 'us'] or fewer
      const y = d.getFullYear(), m = d.getMonth(), dd = d.getDate(), n = dayNum(d), doy = n - dayNum(new Date(y, 0, 1)) + 1, hol = [];
      const ca = (reg || []).indexOf('ca') >= 0, us = (reg || []).indexOf('us') >= 0;
      let han = null;
      if (m === 11 || (m === 0 && dd <= 7)) hol.push('xmas');
      if ((m === 11 && dd === 31) || (m === 0 && dd === 1)) hol.push('newyear');
      if (m === 1 && dd === 14) hol.push('valentine');
      const ln = LUNAR[y]; if (ln) { const k = n - dayNum(new Date(y, ln[0], ln[1])); if (k >= 0 && k <= 2) hol.push('lunar'); }
      if ([easterOf(y), easterOf(y, true)].some((e) => Math.abs(n - dayNum(e)) <= 1)) hol.push('easter');
      if (doy === 256) hol.push('progday');
      if (m === 9 && dd >= 25) hol.push('halloween');
      if (m === 2 && dd === 8) hol.push('womensday');
      if (m === 2 && dd === 14) hol.push('piday');
      if (m === 2 && dd === 17) hol.push('stpatrick');
      if (m === 3 && dd === 1) hol.push('aprilfools');
      if (m === 3 && dd === 22) hol.push('earthday');
      const dw = DIWALI[y]; if (dw && Math.abs(n - dayNum(new Date(y, dw[0], dw[1]))) <= 2) hol.push('diwali');
      [y, y - 1].some((yy) => { const hk = HANUKKAH[yy], k = hk ? n - dayNum(new Date(yy, hk[0], hk[1])) : -9; if (k >= -1 && k <= 7) { hol.push('hanukkah'); han = k; return true; } return false; });
      if ((ca || us) && m === 1 && dd === 2) hol.push('groundhog');
      if ((ca || us) && m === 4 && dd === nthDow(y, 4, 0, 2)) hol.push('mothersday');
      if ((ca || us) && m === 5 && dd === nthDow(y, 5, 0, 3)) hol.push('fathersday');
      if (ca && m === 6 && dd === 1) hol.push('canadaday');
      if (us && m === 6 && dd === 4) hol.push('july4');
      const tca = nthDow(y, 9, 1, 2), tus = nthDow(y, 10, 4, 4);
      if ((ca && m === 9 && dd >= tca - 2 && dd <= tca) || (us && m === 10 && dd >= tus && dd <= tus + 3)) hol.push('thanksgiving');
      if (ca && m === 10 && dd === 11) hol.push('remembrance');
      if (us && m === 10 && dd === 11) hol.push('veterans');
      return { season: SEASONS[Math.floor(((m + 1) % 12) / 3)], hol, doy, y, han };
    }
    let HOL_CFG = null;                                                     // the config's "holidays", as the snapshot brings it
    function holidayConfig(v) {
      const r = Array.isArray(v) ? v.map((x) => String(x).trim().toLowerCase()).filter((x) => REGIONS.indexOf(x) >= 0) : null;
      HOL_CFG = r && r.length ? r : null; CAL = null;
    }
    function regionsNow() {                                                 // where the holidays come from: tests, the address, the config, the browser
      const V = window.OfficeView || {}, q = /[?&]holidays=([a-z,]+)/i.exec(location.search || '');
      const r = Array.isArray(V.holidays) ? V.holidays : q ? q[1].toLowerCase().split(',') : HOL_CFG;
      if (r) return r.filter((x) => x === 'ca' || x === 'us');
      const l = String((navigator.languages && navigator.languages[0]) || navigator.language || ''), c = (/^[a-z]{2,3}[-_]([a-z]{2})\b/i.exec(l) || [])[1];
      return c && /^(ca|us)$/i.test(c) ? [c.toLowerCase()] : [];
    }
    let calAt = -1e9, calOf = '', CAL = null;
    function cal() {                                                        // the office's season and holidays, looked at every 10 s or when forced
      const V = window.OfficeView || {}, reg = regionsNow(), key = String(V.date) + '|' + V.season + '|' + V.xmas + '|' + reg.join(','), now = Date.now();
      if (CAL && key === calOf && now - calAt < 10000) return CAL;
      calAt = now; calOf = key;
      const q = location.search || '', ds = typeof V.date === 'string' ? /^(\d{4})-(\d\d)-(\d\d)$/.exec(V.date) : /[?&]date=(\d{4})-(\d\d)-(\d\d)\b/.exec(q);
      const c = calendar(ds ? new Date(+ds[1], +ds[2] - 1, +ds[3]) : new Date(), reg);
      const sq = /[?&]season=(winter|spring|summer|autumn)\b/.exec(q), forced = SEASONS.indexOf(V.season) >= 0 ? V.season : sq ? sq[1] : null, s = forced || c.season;
      let hol = c.hol.slice();
      const hq = /[?&]holiday=([a-z,]+)/.exec(q); if (hq) hq[1].split(',').forEach((h) => { if (HOLIDAYS.indexOf(h) >= 0 && hol.indexOf(h) < 0) hol.push(h); });
      const xq = /[?&]xmas=([01])\b/.exec(q), xo = V.xmas != null ? !!V.xmas : xq ? xq[1] === '1' : null;
      if (xo === true && hol.indexOf('xmas') < 0) hol.push('xmas');
      if (xo === false) hol = hol.filter((h) => h !== 'xmas');
      const doy = forced ? MID_DOY[forced] : c.doy, has = (h) => hol.indexOf(h) >= 0;
      const snow = has('xmas') || (s === 'winter' && rnd(c.doy, c.y) < 0.5);   // in Christmas time it snows; the rest of the winter on about half the days
      CAL = { season: s, hol, doy, snow, has, reg, han: c.han != null ? c.han : has('hanukkah') ? 7 : null, dayK: 1 + 0.16 * Math.cos(2 * Math.PI * (doy + 10) / 365.25),
        fall: snow ? 'snow' : s === 'spring' ? 'petals' : s === 'autumn' ? 'leaves' : null };
      return CAL;
    }
    function xmas() { return cal().has('xmas'); }
    function skyHour(h) { const k = cal().dayK; return Math.max(0, Math.min(23.99, 13 + (h - 13) * k)); }   // dusk comes sooner in winter, later in summer
    function twinkle(t, i) { return (Math.floor(t * 1.6 + i * 2.3) % 6) !== 0; }   // each light dims now and then, out of step
    function snowCaps(f, W) {                                                   // the first opaque pixel of each column turns to snow
      const im = f.getImageData(0, 0, W, 16), d = im.data;
      for (let x = 0; x < W; x++) for (let y = 0; y < 15; y++) {
        const i = (y * W + x) * 4;
        if (d[i + 3] > 120) { d[i] = 246; d[i + 1] = 250; d[i + 2] = 255; d[i + 3] = 255; if (y < 14 && x % 3) { const j = i + W * 4; d[j] = 222; d[j + 1] = 232; d[j + 2] = 246; d[j + 3] = 255; } break; }
      }
      f.putImageData(im, 0, 0);
    }
    function snowIn(w, i, t) {                                                  // flakes falling past one window, and snow on its outer sill
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      for (let j = 0; j < 9; j++) {
        const ph = rnd(i * 13 + j, 61), sp = 2.2 + (j % 3) * 0.9;
        const fx = Math.max(3, Math.min(28, Math.floor(3 + ph * 26 + Math.sin(t * 0.9 + j * 1.7) * 1.6)));
        const fy = 6 + Math.floor((t * sp + ph * 16) % 15);
        ctx.fillRect(w.x + fx, fy, 1, 1);
      }
      ctx.fillStyle = '#eef3fa'; ctx.fillRect(w.x + 3, 21, 26, 1);
      ctx.fillStyle = '#ffffff'; for (let x = 4; x < 28; x += 5) ctx.fillRect(w.x + x + (i % 2), 20, 2, 1);
    }
    function drawGarlands(t) {                                                  // a green garland draped over each window, five little lights on it
      scene.windows.forEach((w, wi) => {
        const sag = (x) => 2 + Math.round(5 * Math.sin(Math.PI * x / 38));
        for (let x = 0; x <= 38; x++) {                                     // a thin bough, a tuft every third pixel
          ctx.fillStyle = '#2f6b3a'; ctx.fillRect(w.x - 3 + x, sag(x), 1, 1);
          if (x % 3 === 1) { ctx.fillStyle = '#3f8a4a'; ctx.fillRect(w.x - 3 + x, sag(x) - 1, 1, 1); ctx.fillRect(w.x - 4 + x, sag(x) + 1, 3, 1); }
        }
        for (let k = 1; k <= 5; k++) {
          const x = Math.round(38 * k / 6), y = sag(x) + 2, n = wi * 5 + k;
          ctx.fillStyle = twinkle(t, n) ? XMAS_BULBS[n % XMAS_BULBS.length] : '#5a4a3a'; ctx.fillRect(w.x - 3 + x, y, 1, 2);
          if (twinkle(t, n)) { ctx.fillStyle = 'rgba(255,255,255,.7)'; ctx.fillRect(w.x - 3 + x, y, 1, 1); }
        }
      });
    }
    function fallIn(w, i, t, kind) {                                        // petals in spring, leaves in autumn, drifting past one window
      const leaves = kind === 'leaves', cols = leaves ? ['#d9782e', '#c4462a', '#e8b83a', '#a85a24'] : ['#f6b6d0', '#ffe4ef', '#f39ac0'], tt = reduce ? 3 : t;
      for (let j = 0; j < (leaves ? 4 : 5); j++) {
        const ph = rnd(i * 17 + j, 71), c = (tt * (leaves ? 0.11 : 0.08) * (1 + (j % 3) * 0.3) + ph * 1.6) % 1.6;   // a pause between one and the next
        if (c > 1) continue;
        const x = Math.max(3, Math.min(28, Math.floor(3 + ph * 20 + c * 6 + Math.sin(tt * 2.1 + j * 2.3) * 2))), y = 6 + Math.floor(c * 15);
        ctx.fillStyle = cols[j % cols.length]; ctx.fillRect(w.x + x, y, leaves && Math.floor(tt * 3 + j) % 2 ? 2 : 1, 1);
      }
    }
    function butterflyIn(w, i, t) {                                         // a summer day: now and then a butterfly crosses a window
      if (i % 3 || reduce) return;
      const c = (t * 0.06 + i * 0.29) % 1; if (c > 0.3) return;
      const k = c / 0.3, x = w.x + 4 + Math.floor(k * 22), y = 11 + Math.round(Math.sin(k * 11) * 3), up = Math.floor(t * 8) % 2;
      ctx.fillStyle = ['#ffd23a', '#ffffff', '#ff9a4a'][(i / 3) % 3 | 0]; ctx.fillRect(x - 1, y - up, 1, 1); ctx.fillRect(x + 1, y - up, 1, 1);
      ctx.fillStyle = '#3a2a1a'; ctx.fillRect(x, y, 1, 1);
    }
    function batIn(w, i, t) {                                               // Halloween at dusk and at night: a bat flaps across the sky
      if (i % 2 || reduce) return;
      const c = (t * 0.05 + i * 0.41) % 1; if (c > 0.35) return;
      const k = c / 0.35, x = w.x + 27 - Math.floor(k * 24), y = 9 + Math.round(Math.sin(k * 7) * 2), up = Math.floor(t * 9) % 2;
      ctx.fillStyle = '#120a14'; ctx.fillRect(x - 1, y, 3, 1); ctx.fillRect(x - 2, y - 1 + up * 2, 1, 1); ctx.fillRect(x + 2, y - 1 + up * 2, 1, 1);
    }
    const FIREWORK_COLS = ['#ffd35a', '#ff6ad5', '#6ae0ff', '#9dff8a', '#ffffff', '#ff7a4a'];   // never FW: that is the free sprites' frame width
    const FIREWORKS = { canadaday: ['#ff3b3b', '#ffffff', '#ff8a7a'], july4: ['#ff3b3b', '#ffffff', '#5a8aff'] };   // Canada Day, the Fourth
    function fireworksIn(w, i, t, cols) {                                   // New Year's Eve and Day at night: bursts over the houses
      cols = cols || FIREWORK_COLS;
      const tt = reduce ? 0.6 : t;
      for (let b = 0; b < 2; b++) {
        const per = 2.6 + b * 0.9, c = ((tt + rnd(i, b + 81) * per) % per) / per; if (c > 0.55) continue;
        const k = c / 0.55, n = Math.floor((tt + rnd(i, b + 81) * per) / per), cx = w.x + 6 + Math.floor(rnd(i * 3 + n, b + 83) * 20), cy = 9 + Math.floor(rnd(n, i + b + 84) * 5);
        ctx.fillStyle = cols[(i + n + b) % cols.length]; ctx.globalAlpha = k < 0.7 ? 1 : (1 - k) / 0.3;
        if (k < 0.12) ctx.fillRect(cx, cy + Math.round((0.12 - k) * 60), 1, 1);   // the rocket going up
        else { const r = 1 + Math.round(k * 4); for (let a = 0; a < 8; a++) { const x = cx + Math.round(Math.cos(a * Math.PI / 4) * r), y = cy + Math.round(Math.sin(a * Math.PI / 4) * r); if (x > w.x + 2 && x < w.x + 29 && y > 5 && y < 22) ctx.fillRect(x, y, 1, 1); } }
        ctx.globalAlpha = 1;
      }
    }
    // the holiday's string over each window: Christmas keeps its garland; then lanterns, hearts, bunting, Halloween lights, binary;
    // a day's own string when two days meet goes by this order. The newer strings do not move, so each is drawn once and put
    // up over every window as one picture.
    const HOL_STRING = ['xmas', 'lunar', 'diwali', 'hanukkah', 'valentine', 'stpatrick', 'easter', 'mothersday', 'fathersday', 'canadaday', 'july4',
      'thanksgiving', 'halloween', 'progday', 'piday', 'womensday', 'aprilfools', 'earthday'];
    const STILL_STRINGS = { diwali: 1, stpatrick: 1, mothersday: 1, fathersday: 1, canadaday: 1, july4: 1, thanksgiving: 1, piday: 1, womensday: 1, aprilfools: 1, earthday: 1 };
    const DIGITS = { 3: ['###', '..#', '.##', '..#', '###'], 1: ['.#.', '##.', '.#.', '.#.', '###'], 4: ['#.#', '#.#', '###', '..#', '..#'],
      5: ['###', '#..', '###', '..#', '###'], 9: ['###', '#.#', '###', '..#', '###'], '.': ['...', '...', '...', '...', '.#.'] };
    const strSpr = {};
    function stringSprite(h) {                                              // one window's string for a day whose string stands still
      if (strSpr[h]) return strSpr[h];
      const c = cv(44, 14), g = c.getContext('2d'), P = (col, x, y, ww, hh) => { g.fillStyle = col; g.fillRect(x, y, ww, hh); };
      const sag = (x) => 1 + Math.round(4 * Math.sin(Math.PI * x / 38)), line = (col) => { for (let x = 0; x <= 38; x++) P(col, x, sag(x), 1, 1); };
      const along = (n, f) => { for (let k = 0; k < n; k++) { const x = 3 + Math.round(k * 32 / (n - 1)); f(x, sag(x) + 1, k); } };
      if (h === 'diwali') {                                                 // a garland of marigolds, two rows of flowers, three strands hanging
        for (let x = 0; x <= 38; x++) { P(x % 2 ? '#ffb02a' : '#ff8a1e', x, sag(x), 1, 1); P(x % 3 ? '#ffc83a' : '#e8701a', x, sag(x) + 1, 1, 1); }
        [9, 19, 29].forEach((x) => { for (let k = 0; k < 3; k++) P(k % 2 ? '#ffc83a' : '#ff8a1e', x, sag(x) + 2 + k, 1, 1); P('#d8282a', x, sag(x) + 5, 1, 1); });
      } else if (h === 'stpatrick') {                                       // shamrocks
        line('#2e5a30');
        along(5, (x, y) => { P('#3fae4a', x, y, 1, 1); P('#7ad66a', x, y, 1, 1); P('#3fae4a', x - 1, y + 1, 1, 1); P('#2e8a3a', x, y + 1, 1, 1); P('#3fae4a', x + 1, y + 1, 1, 1); P('#2e6b30', x, y + 2, 1, 1); });
      } else if (h === 'womensday') {                                       // sprigs of mimosa
        line('#4a6a32');
        along(5, (x, y) => { [[0, 0], [-1, 1], [1, 1], [0, 2], [-1, 3], [1, 3]].forEach(([dx, dy], j) => P(j % 2 ? '#ffd83a' : '#fff08a', x + dx, y + dy, 1, 1)); P('#5a9a3a', x, y + 1, 1, 1); P('#5a9a3a', x, y + 4, 1, 1); });
      } else if (h === 'piday') {                                           // 3.14159 on paper cards
        line('#5a4a3a');
        '3.14159'.split('').forEach((ch, k) => {
          const x = 2 + k * 5, y = sag(x + 2) + 1;
          P('#f3e3c2', x, y, 5, 7); P('#c8a878', x, y + 6, 5, 1);
          DIGITS[ch].forEach((row, j) => [...row].forEach((b, i) => { if (b === '#') P('#7a3a14', x + 1 + i, y + 1 + j, 1, 1); }));
        });
      } else if (h === 'aprilfools') {                                      // a jester's diamonds
        line('#5a4a3a');
        along(7, (x, y, k) => { const c1 = ['#e8304a', '#ffd23a', '#3fae4a', '#4a7fd0'][k % 4]; P(c1, x, y, 1, 1); P(c1, x - 1, y + 1, 3, 1); P(c1, x, y + 2, 1, 1); P('#ffe9a8', x, y + 3, 1, 1); });
      } else if (h === 'earthday') {                                        // leaves
        line('#4a5a32');
        along(7, (x, y, k) => { const c1 = k % 2 ? '#4aa84a' : '#7ad66a'; P(c1, x, y, 2, 1); P(c1, x - 1, y + 1, 3, 1); P(c1, x - 1, y + 2, 2, 1); P('#2e6b30', x, y + 1, 1, 1); });
      } else if (h === 'mothersday') {                                      // flowers
        line('#4a6a32');
        along(5, (x, y, k) => { const c1 = ['#ff8fb8', '#e8304a', '#ffffff'][k % 3]; P(c1, x, y, 1, 1); P(c1, x - 1, y + 1, 1, 1); P(c1, x + 1, y + 1, 1, 1); P(c1, x, y + 2, 1, 1); P('#ffd23a', x, y + 1, 1, 1); });
      } else if (h === 'fathersday') {                                      // neckties
        line('#5a4a3a');
        along(5, (x, y, k) => { const c1 = ['#2a4a9a', '#9a2a3a', '#2a7a5a'][k % 3]; P('#1a1a2a', x, y, 1, 1); P(c1, x, y + 1, 1, 2); P(c1, x - 1, y + 3, 3, 2); P('#ffffff55', x - 1, y + 3, 1, 1); P(c1, x, y + 5, 1, 1); });
      } else if (h === 'canadaday' || h === 'july4') {                      // pennants: red and white; red, white and blue
        line('#5a4a3a');
        const cols = h === 'canadaday' ? ['#d8282a', '#f4f0e8'] : ['#d8282a', '#f4f0e8', '#2a4a9a'];
        for (let k = 0; k < 7; k++) { const x = 2 + k * 5, y = sag(x + 2) + 1, c1 = cols[k % cols.length]; P(c1, x, y, 5, 1); P(c1, x + 1, y + 1, 3, 1); P(c1, x + 2, y + 2, 1, 1); if (c1 === '#2a4a9a') P('#ffffff', x + 2, y, 1, 1); }
      } else if (h === 'thanksgiving') {                                    // autumn leaves
        line('#5a4a3a');
        along(7, (x, y, k) => { const c1 = ['#d9782e', '#c4462a', '#e8b83a', '#a85a24'][k % 4]; P(c1, x - 1, y, 1, 1); P(c1, x + 1, y, 1, 1); P(c1, x - 1, y + 1, 3, 1); P(c1, x, y + 2, 1, 1); P('#6a3a1a', x, y + 3, 1, 1); });
      }
      strSpr[h] = c;
      return c;
    }
    function drawDecor(t, C) {
      const h = HOL_STRING.find((k) => C.has(k));
      if (!h) return;
      if (h === 'xmas') { drawGarlands(t); return; }
      if (STILL_STRINGS[h]) { const sp = stringSprite(h); scene.windows.forEach((w) => ctx.drawImage(sp, w.x - 3, 0)); return; }
      const sag = (x) => 1 + Math.round(4 * Math.sin(Math.PI * x / 38)), P = (c, x, y, ww, hh) => { ctx.fillStyle = c; ctx.fillRect(x, y, ww, hh); };
      scene.windows.forEach((w, wi) => {
        const x0 = w.x - 3;
        if (h !== 'lunar') for (let x = 0; x <= 38; x++) P(h === 'halloween' || h === 'hanukkah' ? '#1a1218' : '#5a4a3a', x0 + x, sag(x), 1, 1);   // the string
        if (h === 'lunar') [8, 30].forEach((x, k) => {                       // two red lanterns on cords
          const lx = x0 + x, sw = reduce ? 0 : Math.round(Math.sin(t * 1.3 + wi + k) * 0.6);
          P('#3a2a1a', lx + 1, 0, 1, 2); P('#f2c14e', lx - 1 + sw, 2, 5, 1); P('#d8282a', lx - 2 + sw, 3, 7, 4); P('#ff5a4a', lx - 1 + sw, 3, 2, 4);
          P('#a81a1e', lx - 2 + sw, 6, 7, 1); P('#f2c14e', lx - 1 + sw, 7, 5, 1); P('#f2c14e', lx + 1 + sw, 8, 1, 2);
        });
        else if (h === 'valentine') for (let k = 1; k <= 4; k++) { const x = x0 + Math.round(38 * k / 5) - 1, y = sag(x - x0) + 1, c = k % 2 ? '#e8304a' : '#ff8fb8';   // little hearts
          P(c, x, y, 1, 1); P(c, x + 2, y, 1, 1); P(c, x, y + 1, 3, 1); P(c, x + 1, y + 2, 1, 1); }
        else if (h === 'easter') for (let k = 0; k < 7; k++) { const x = x0 + 3 + k * 5, y = sag(x - x0) + 1, c = ['#f6c6d8', '#fff1a8', '#b8e6c8', '#c6d4ff', '#ffd0a8'][(k + wi) % 5];   // pastel bunting
          P(c, x, y, 3, 1); P(c, x + 1, y + 1, 1, 1); }
        else if (h === 'halloween') for (let k = 1; k <= 5; k++) { const x = x0 + Math.round(38 * k / 6), y = sag(x - x0) + 1, n = wi * 5 + k, on = twinkle(t, n);   // orange and violet lights
          P(on ? (n % 2 ? '#ff8a1e' : '#a35cff') : '#3a2a30', x, y, 1, 2); }
        else if (h === 'hanukkah') for (let k = 1; k <= 5; k++) { const x = x0 + Math.round(38 * k / 6), y = sag(x - x0) + 1, n = wi * 5 + k, on = twinkle(t, n);   // blue and white lights
          P(on ? (n % 2 ? '#5a9aff' : '#f4f8ff') : '#2a3248', x, y, 1, 2); }
        else if (h === 'progday') '100000000'.split('').forEach((b, k) => {   // 256 in binary, one card a digit
          const x = x0 + 2 + k * 4, y = sag(x - x0) + 1;
          P('#0b1a10', x, y, 3, 4);
          if (b === '1') P('#58f07a', x + 1, y + 1, 1, 3);
          else { P('#58f07a', x, y + 1, 3, 1); P('#58f07a', x, y + 3, 3, 1); P('#58f07a', x, y + 1, 1, 3); P('#58f07a', x + 2, y + 1, 1, 3); }
        });
      });
    }
    function menorahWin() { const ws = scene.windows.slice().sort((a, b) => a.x - b.x); return ws[Math.floor(ws.length / 2)]; }   // one window, near the middle
    function hanukkahLit(C, L) { return C.han == null ? 0 : Math.max(0, Math.min(8, C.han + 1 + (L.dark > 0.3 ? 1 : 0))); }   // the candles: tonight's at dusk
    function drawSills(t, C, L) {                                           // what stands on the inner sills, in front of the glass
      const P = (c, x, y, ww, hh) => { ctx.fillStyle = c; ctx.fillRect(x, y, ww, hh); }, lit = L.dark > 0.3;
      if (C.has('diwali')) scene.windows.forEach((w, wi) => [5, 16, 27].forEach((dx, k) => {   // three clay lamps on each sill
        const x = w.x + dx, fl = reduce ? 1 : twinkle(t * 2.2, wi * 3 + k) ? 1 : 0;
        P('#c8743a', x - 2, 22, 5, 1); P('#e8945a', x - 2, 22, 1, 1); P('#7a3a14', x - 1, 23, 3, 1);   // on the sill: the rim, the bowl
        P('#ff9a2a', x, 21, 1, 1); if (fl || lit) P('#ffe08a', x, 20, 1, 1);
      }));
      if (C.has('hanukkah')) {                                              // a menorah: nine branches, a candle for each night so far, the helper in the middle
        const w = menorahWin(), cx = w.x + 16, n = hanukkahLit(C, L), gold = '#d8a838', dim = '#a87a28';
        P(dim, cx - 2, 23, 5, 1); P(gold, cx - 1, 22, 3, 1); P(gold, cx, 18, 1, 4); P(gold, cx - 8, 18, 17, 1); P(dim, cx - 8, 19, 17, 1); P(gold, cx, 15, 1, 3);
        const places = [8, 7, 6, 5, 3, 2, 1, 0];                            // from the right, as they are placed
        for (let k = 0; k < n; k++) { const x = cx - 8 + places[k] * 2; P(gold, x, 17, 1, 1); P(k % 2 ? '#cfe0ff' : '#f4f0e8', x, 15, 1, 2); if (lit) { P('#ffb83a', x, 14, 1, 1); if (reduce || twinkle(t, k + 60)) P('#fff2b0', x, 13, 1, 1); } }
        if (n) { P('#f4f0e8', cx, 12, 1, 3); if (lit) { P('#ffb83a', cx, 11, 1, 1); P('#fff2b0', cx, 10, 1, 1); } }
      }
      if (C.has('remembrance') || C.has('veterans')) scene.windows.forEach((w) => {   // a poppy where the frames cross, nothing more
        const x = w.x + 15;
        P('#c8202a', x, 11, 2, 1); P('#c8202a', x - 1, 12, 4, 2); P('#c8202a', x, 14, 2, 1); P('#ff5a4a', x, 11, 1, 1); P('#1a1008', x, 13, 2, 1);
      });
    }
    function groundhogIn(w, i, t) {                                         // Groundhog Day by day: one comes up out of the snow, looks about and goes down
      if (i % 2 === 0 && scene.windows.length > 1) return;
      const c = reduce ? 0.2 : (t * 0.045 + i * 0.37) % 1; if (c > 0.42) return;
      const up = Math.round(5 * Math.min(1, c / 0.06, (0.42 - c) / 0.06)), x = w.x + 8 + (i % 3) * 5, top = 22 - up, look = Math.floor(c * 14) % 3 - 1;
      const P = (col, xx, yy, ww, hh) => { const y0 = Math.max(6, yy), y1 = Math.min(22, yy + hh); if (y1 > y0) { ctx.fillStyle = col; ctx.fillRect(xx, y0, ww, y1 - y0); } };
      P('#7a4e2a', x, top, 5, 22 - top); P('#9a6a3c', x + 1, top + 2, 3, 22 - top - 2); P('#7a4e2a', x, top - 1, 1, 1); P('#7a4e2a', x + 4, top - 1, 1, 1);
      P('#1a1008', x + 1 + Math.max(0, look), top + 1, 1, 1); P('#1a1008', x + 3 + Math.min(0, look), top + 1, 1, 1); P('#3a2010', x + 2, top + 2, 1, 1);
      P('#eef3fa', x - 2, 21, 9, 1);                                          // the snow it came up through
    }
    const FOOT = ['halloween', 'easter', 'valentine', 'thanksgiving', 'diwali', 'hanukkah', 'stpatrick', 'canadaday', 'july4', 'mothersday', 'womensday', 'earthday', 'aprilfools', 'piday'];
    function drawHolidayFoot(o, t, C) {                                     // beside the lounge's potted plant: a pumpkin, eggs, a heart balloon
      const x = o.x + o.w - 2, f = o.foot, P = (c, xx, yy, ww, hh) => { ctx.fillStyle = c; ctx.fillRect(x + xx, f + yy, ww, hh); };
      const h = FOOT.find((k) => C.has(k));                                  // one thing at a time, by this order
      if (h === 'halloween') {
        P(PAL.line, -1, -8, 10, 8); P('#e0701e', 0, -7, 8, 7); P('#f59a3a', 1, -7, 2, 6); P('#b8521a', 4, -7, 1, 7); P('#3f6b2a', 3, -9, 2, 2);
        const fl = reduce ? 1 : 0.7 + 0.3 * Math.sin(t * 13) * Math.sin(t * 5.3), eye = 'rgb(255,' + Math.round(200 + 40 * fl) + ',90)';
        P(eye, 1, -5, 2, 1); P(eye, 5, -5, 2, 1); P(eye, 2, -3, 4, 1); P('#7a3410', 3, -3, 1, 1);
      }
      if (h === 'easter') {
        P(PAL.line, -1, -5, 11, 5); P('#a8743a', 0, -4, 9, 4); P('#c8945a', 0, -4, 9, 1); P('#7a5228', 0, -1, 9, 1);
        [['#f27aa8', 1], ['#7ac8f2', 3], ['#f2d84a', 5], ['#8ae07a', 7]].forEach(([c, dx]) => { P(c, dx - 1, -7, 2, 3); P('#ffffff', dx - 1, -7, 1, 1); });
      }
      if (h === 'valentine') {
        const bob = reduce ? 0 : Math.round(Math.sin(t * 1.4)), hx = 3, hy = -22 + bob;
        P('#c8c0b8', hx + 2, hy + 5, 1, 22 - 5 - bob - 6);
        P('#e8304a', hx, hy, 2, 1); P('#e8304a', hx + 3, hy, 2, 1); P('#e8304a', hx - 1, hy + 1, 7, 2); P('#e8304a', hx, hy + 3, 5, 1); P('#e8304a', hx + 1, hy + 4, 3, 1); P('#e8304a', hx + 2, hy + 5, 1, 1);
        P('#ff9ab0', hx, hy + 1, 1, 1);
      }
      if (h === 'thanksgiving') {                                           // a turkey, its tail spread
        [['#c4462a', 5], ['#e8902a', 4], ['#e8c23a', 3]].forEach(([c, r], j) => { for (let dx = -r; dx <= r; dx++) { const hh = Math.round(Math.sqrt(r * r - dx * dx)); P(c, 4 + dx, -5 - hh - j, 1, hh + 1); } });
        P(PAL.line, 1, -6, 7, 5); P('#7a4a2a', 2, -6, 5, 4); P('#9a6a3a', 2, -6, 2, 1); P('#7a4a2a', 6, -9, 2, 3); P('#e8b83a', 8, -8, 1, 1); P('#d8282a', 7, -7, 1, 2); P('#1a1008', 6, -9, 1, 1);
        P('#c8902a', 3, -2, 1, 2); P('#c8902a', 5, -2, 1, 2);
      }
      if (h === 'diwali') {                                                 // a rangoli on the floor
        [[4, 0, '#e8306a'], [3, 1, '#ff9a1e'], [5, 1, '#ff9a1e'], [2, 2, '#ffd23a'], [4, 2, '#3ab0e8'], [6, 2, '#ffd23a'], [3, 3, '#ff9a1e'], [5, 3, '#ff9a1e'], [4, 4, '#e8306a'],
          [1, 2, '#e8306a'], [7, 2, '#e8306a'], [4, 1, '#ffffff'], [4, 3, '#ffffff']].forEach(([dx, dy, c]) => P(c, dx, dy - 3, 1, 1));
      }
      if (h === 'hanukkah') {                                               // a dreidel
        P(PAL.line, 1, -7, 7, 6); P('#3a6ad8', 2, -6, 5, 4); P('#6a9aff', 2, -6, 1, 3); P('#3a6ad8', 3, -2, 3, 1); P('#3a6ad8', 4, -1, 1, 1); P('#c8c0b8', 4, -9, 1, 3); P('#f4f0e8', 4, -5, 1, 2);
      }
      if (h === 'stpatrick') {                                              // a pot of gold
        P(PAL.line, 0, -6, 9, 6); P('#2a2a2e', 1, -5, 7, 5); P('#4a4a52', 1, -5, 7, 1); P('#ffd23a', 1, -7, 7, 2); P('#fff08a', 2, -7, 1, 1); P('#fff08a', 5, -8, 1, 1); P('#c8962a', 3, -6, 4, 1);
      }
      if (h === 'canadaday' || h === 'july4') {                             // a little flag on its stick
        P('#c8c0b8', 1, -16, 1, 16); const fx = 2, fy = -16;
        if (h === 'canadaday') { P('#d8282a', fx, fy, 2, 5); P('#f4f0e8', fx + 2, fy, 5, 5); P('#d8282a', fx + 7, fy, 2, 5); P('#d8282a', fx + 4, fy + 1, 1, 3); P('#d8282a', fx + 3, fy + 2, 3, 1); }
        else { for (let r = 0; r < 6; r++) P(r % 2 ? '#f4f0e8' : '#d8282a', fx, fy + r, 9, 1); P('#2a4a9a', fx, fy, 4, 3); P('#ffffff', fx + 1, fy + 1, 1, 1); P('#ffffff', fx + 3, fy, 1, 1); P('#ffffff', fx + 3, fy + 2, 1, 1); }
      }
      if (h === 'mothersday' || h === 'womensday') {                        // flowers in a vase: tulips; or mimosa
        P(PAL.line, 1, -6, 7, 6); P(h === 'mothersday' ? '#4a7fd0' : '#c8d8e0', 2, -5, 5, 5); P('#ffffff66', 2, -5, 1, 4);
        P('#4a8a3a', 3, -10, 1, 4); P('#4a8a3a', 5, -11, 1, 5); P('#4a8a3a', 4, -9, 1, 3);
        if (h === 'mothersday') [[2, -12, '#e8304a'], [5, -13, '#ff8fb8'], [3, -11, '#ff8fb8'], [6, -11, '#e8304a']].forEach(([dx, dy, c]) => P(c, dx, dy, 2, 2));
        else [[2, -12], [4, -13], [6, -12], [3, -10], [5, -11], [7, -10], [1, -10]].forEach(([dx, dy], j) => P(j % 2 ? '#ffd83a' : '#fff08a', dx, dy, 1, 1));
      }
      if (h === 'earthday') {                                               // a globe on its stand
        P('#7a5228', 1, -1, 7, 1); P('#7a5228', 4, -3, 1, 2);
        [[2, 3], [1, 5], [0, 7], [0, 7], [0, 7], [1, 5], [2, 3]].forEach(([dx, ww], r) => P('#3a7ad8', dx + 1, -10 + r, ww, 1));
        [[2, -9, 2], [1, -7, 3], [5, -6, 2], [3, -5, 2]].forEach(([dx, dy, ww]) => P('#5aa84a', dx, dy, ww, 1)); P('#9ad0ff', 3, -10, 1, 1);
      }
      if (h === 'aprilfools') {                                             // a rubber duck
        P(PAL.line, -1, -5, 9, 5); P('#f2c230', 0, -4, 7, 3); P('#c8962a', 0, -2, 7, 1); P('#fff08a', 1, -4, 3, 1); P('#f2c230', 6, -5, 1, 1);
        P(PAL.line, 0, -8, 5, 4); P('#f2c230', 1, -7, 3, 3); P('#ff8a1e', -1, -6, 2, 1); P('#1a1008', 2, -7, 1, 1);
      }
      if (h === 'piday') {                                                  // a pie
        P(PAL.line, -1, -4, 11, 4); P('#a8743a', 0, -3, 9, 3); P('#e8b86a', 0, -4, 9, 1); P('#c8843a', 1, -3, 7, 1);
        for (let k = 1; k < 9; k += 2) P('#f0d08a', k, -4, 1, 1);
      }
    }
    function treeLights(o) {                                                   // where the tree's lights hang, in art pixels
      const cx = o.x + Math.round(o.w / 2) + 3, foot = o.foot, out = [];
      [[-6, 9], [5, 11], [-3, 15], [7, 17], [-8, 19], [2, 21], [-4, 25], [6, 26], [-9, 28], [1, 29], [9, 30], [-2, 18]]
        .forEach(([dx, dy]) => out.push([cx + dx, foot - 6 - (34 - dy)]));
      return out;
    }
    function drawTree(o, t) {                                                  // a spruce in a red pot, lights, tinsel, a star, presents at its foot
      const cx = o.x + Math.round(o.w / 2) + 3, foot = o.foot, top = foot - 40;   // a little off the wall
      ctx.fillStyle = '#7a3b22'; ctx.fillRect(cx - 1, foot - 9, 3, 4);                                        // the trunk
      ctx.fillStyle = PAL.line; ctx.fillRect(cx - 6, foot - 6, 13, 6);
      ctx.fillStyle = '#b8323a'; ctx.fillRect(cx - 5, foot - 5, 11, 5); ctx.fillStyle = '#d9525a'; ctx.fillRect(cx - 5, foot - 5, 11, 1);   // the pot
      [[0, 9, 4], [7, 16, 7], [15, 25, 10], [23, 34, 12]].forEach(([y0, y1, half]) => {                     // four tiers, top to bottom
        for (let y = y0; y <= y1; y++) {
          const hw = Math.round(1 + (half - 1) * (y - y0) / (y1 - y0));
          ctx.fillStyle = PAL.line; ctx.fillRect(cx - hw - 1, top + y, 2 * hw + 3, 1);
          ctx.fillStyle = y % 3 ? '#2e6b3c' : '#24573a'; ctx.fillRect(cx - hw, top + y, 2 * hw + 1, 1);
          ctx.fillStyle = '#3f8a4a'; ctx.fillRect(cx - hw, top + y, Math.max(1, hw - 1), 1);                // the lit side
        }
      });
      ctx.fillStyle = 'rgba(255,226,140,.85)';                                                               // tinsel, two loops
      for (let x = -7; x <= 7; x++) ctx.fillRect(cx + x, top + 20 + Math.round(Math.abs(x) / 3), 1, 1);
      for (let x = -10; x <= 10; x++) ctx.fillRect(cx + x, top + 30 - Math.round((10 - Math.abs(x)) / 4), 1, 1);
      treeLights(o).forEach(([x, y], i) => {
        const on = twinkle(t, i + 40);
        ctx.fillStyle = on ? XMAS_BULBS[i % XMAS_BULBS.length] : '#3b4a3a'; ctx.fillRect(x, y, 2, 2);
        if (on) { ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.fillRect(x, y, 1, 1); }
      });
      const sb = 0.75 + 0.25 * Math.sin(t * 2.4);                                                             // the star
      ctx.fillStyle = 'rgba(255,214,90,' + sb.toFixed(2) + ')'; ctx.fillRect(cx - 1, top - 4, 3, 3); ctx.fillRect(cx, top - 6, 1, 7); ctx.fillRect(cx - 3, top - 3, 7, 1);
      ctx.fillStyle = '#fff6c8'; ctx.fillRect(cx, top - 3, 1, 1);
      [[-15, 7, 6, '#4a7fd0', '#f2d35a'], [9, 8, 5, '#d9525a', '#f4f0e8'], [-9, 5, 4, '#5aa86a', '#d9525a']].forEach(([dx, w, h, box, ribbon]) => {   // presents
        const x = cx + dx, y = foot - h;
        ctx.fillStyle = PAL.line; ctx.fillRect(x - 1, y - 1, w + 2, h + 1);
        ctx.fillStyle = box; ctx.fillRect(x, y, w, h);
        ctx.fillStyle = ribbon; ctx.fillRect(x + (w >> 1), y, 1, h); ctx.fillRect(x, y + (h >> 1), w, 1); ctx.fillRect(x + (w >> 1) - 1, y - 2, 3, 2);
      });
    }
    function drawWindows(L, t, h) {
      const C = cal(), key = Math.round(h * 12) + ':' + scene.ver + ':' + C.season + C.hol.join(',') + ':' + TS.id;
      if (key !== panoKey) { pano = TH.pano ? TH.pano(L, h) : buildPano(L, h); if (TH.grade && !TH.pano) pano = gradeImg(pano, TH.grade); panoKey = key; }
      const fw = (C.has('newyear') || C.has('canadaday') || C.has('july4')) && L.dark > 0.45, bats = C.has('halloween') && L.dark > 0.35, fly = C.season === 'summer' && L.dark < 0.3 && !TH.rain;
      const fwCols = C.has('newyear') ? null : FIREWORKS[C.has('canadaday') ? 'canadaday' : 'july4'], hog = C.has('groundhog') && L.dark < 0.5;
      scene.windows.forEach((w, i) => {
        ctx.drawImage(pano, w.x + 3, 0, 26, 16, w.x + 3, 6, 26, 16);
        if (i === scene.pigeonWin && L.dark < 0.5 && imgs.A_PIGEON) {                // a pigeon on the outer sill, now and then
          const cyc = t % 140;
          if (cyc > 25 && cyc < 75) { const k = Math.floor(t * 5) % 14, f = k < 6 ? k : 0; ctx.drawImage(imgs.A_PIGEON, f * 16, 0, 16, 16, w.x + (cyc < 50 ? 4 : 12), 6, 16, 16); }
        }
        if (fw) fireworksIn(w, i, t, fwCols);
        if (hog) groundhogIn(w, i, t);
        if (C.fall === 'snow') snowIn(w, i, t); else if (C.fall) fallIn(w, i, t, C.fall);   // in neon the rain turns to snow in winter
        if (fly) butterflyIn(w, i, t);
        if (bats) batIn(w, i, t);
        if (TH.window) TH.window(w, i, t);
        ctx.fillStyle = PAL.frame; ctx.fillRect(w.x + 15, 6, 2, 16); ctx.fillRect(w.x + 3, 13, 26, 1);
        ctx.fillStyle = 'rgba(255,255,255,.3)'; ctx.fillRect(w.x + 5, 8, 1, 3); ctx.fillRect(w.x + 6, 7, 1, 1); ctx.fillRect(w.x + 19, 15, 1, 2);
      });
      drawDecor(t, C);
      drawSills(t, C, L);
    }
    function drawSun(L, h) {                                                    // daylight falls through the windows onto the floor
      if (L.dark > 0.5) return;
      const S = cal().season, gold = h < 9 || h > 16.5, a = (gold ? 0.2 : 0.11) * (1 - L.dark * 1.6) * (S === 'summer' ? 1.25 : S === 'winter' ? 0.85 : 1), sh = Math.round((13 - h) * 2.2);
      ctx.save(); ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = gold ? 'rgba(255,196,130,' + a.toFixed(3) + ')' : 'rgba(255,246,220,' + a.toFixed(3) + ')';
      scene.windows.forEach((w) => { ctx.beginPath(); ctx.moveTo(w.x + 3, 34); ctx.lineTo(w.x + 29, 34); ctx.lineTo(w.x + 33 + sh, 78); ctx.lineTo(w.x - 1 + sh, 78); ctx.closePath(); ctx.fill(); });
      ctx.restore();
    }

    // daylight: keyframes of ambient light (multiplied over the room) and of the sky in the windows
    const SKY = [[0, [74, 60, 82], '#0f1630', '#24305a'], [5, [80, 66, 90], '#141b38', '#2d3866'], [6.5, [226, 188, 170], '#7d7fc0', '#f3b08a'],
      [8, [242, 224, 200], '#8fc8ef', '#d6eefb'], [16.5, [238, 216, 188], '#8fc8ef', '#d6eefb'], [18, [232, 186, 150], '#f39a5b', '#ffd59a'],
      [19.5, [130, 100, 124], '#5a4f8f', '#e58a6a'], [21, [84, 66, 92], '#141b38', '#2a3566'], [24, [74, 60, 82], '#0f1630', '#24305a']];
    function mixHex(a, b, k) { const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16); const ch = (s) => Math.round(((pa >> s) & 255) * (1 - k) + ((pb >> s) & 255) * k); return 'rgb(' + ch(16) + ',' + ch(8) + ',' + ch(0) + ')'; }
    function daylight(h) {
      let i = 0; while (i < SKY.length - 2 && h >= SKY[i + 1][0]) i++;
      const a = SKY[i], b = SKY[i + 1], k = Math.max(0, Math.min(1, (h - a[0]) / (b[0] - a[0])));
      const amb = a[1].map((v, j) => Math.round(v * (1 - k) + b[1][j] * k));
      return { amb, top: mixHex(a[2], b[2], k), bot: mixHex(a[3], b[3], k), dark: Math.max(0, Math.min(1, 1 - (amb[0] * 0.3 + amb[1] * 0.59 + amb[2] * 0.11) / 245)) };
    }
    function hourNow() {
      if (window.OfficeView && window.OfficeView.hour != null) return window.OfficeView.hour;
      const d = new Date(); return d.getHours() + d.getMinutes() / 60;
    }

    function holidayGlows(glow, k, kl, t) {                                 // the light of the holiday's string, the pumpkin's candle, the fireworks
      const C = cal(), h = HOL_STRING.find((q) => C.has(q));
      if (h && h !== 'xmas') { const col = { lunar: '255,90,60', valentine: '255,110,170', easter: '255,236,200', halloween: '255,150,40', progday: '90,240,140',
          diwali: '255,170,60', hanukkah: '120,170,255', stpatrick: '90,220,110', mothersday: '255,140,190', fathersday: '150,180,255', canadaday: '255,110,100',
          july4: '200,200,255', thanksgiving: '255,160,70', piday: '255,236,200', womensday: '255,220,90', aprilfools: '255,200,90', earthday: '120,220,140' }[h];
        scene.windows.forEach((w) => glow(w.x + 16, 4, 20, col, (h === 'lunar' || h === 'diwali' ? 0.38 : 0.24) * k)); }
      if (C.has('diwali') && k > 0.3) scene.windows.forEach((w) => glow(w.x + 16, 21, 22, '255,170,70', 0.42 * k));   // the lamps on the sills
      if (C.has('hanukkah') && k > 0.3 && hanukkahLit(C, { dark: k })) { const w = menorahWin(); glow(w.x + 16, 14, 16, '255,200,120', 0.5 * k); }
      if (C.has('halloween') && scene.xtree) { const o = scene.xtree; glow(o.x + o.w + 2, o.foot - 4, 18, '255,160,60', (0.5 + 0.15 * Math.sin(t * 13)) * kl); }
      if ((C.has('newyear') || C.has('canadaday') || C.has('july4')) && k > 0.45) scene.windows.forEach((w, i) => { const c = ((t + rnd(i, 81) * 2.6) % 2.6) / 2.6; if (c > 0.07 && c < 0.4) glow(w.x + 16, 12, 22, '255,220,180', 0.3 * k * (1 - c / 0.4)); });
    }
    let lightCv = null, lc = null;
    function drawLight(L, t, owners) {
      if (!lightCv || lightCv.width !== scene.w || lightCv.height !== scene.h) { lightCv = document.createElement('canvas'); lightCv.width = scene.w; lightCv.height = scene.h; lc = lightCv.getContext('2d'); }
      const k = L.dark, kl = Math.max(k, 0.45);                       // lamps, the stove and the fish tank are lit by day too
      lc.globalCompositeOperation = 'source-over';
      lc.fillStyle = 'rgb(' + L.amb.join(',') + ')'; lc.fillRect(0, 0, scene.w, scene.h);
      if (k < 0.02) return false;
      lc.globalCompositeOperation = 'lighter';
      const glow = (x, y, r, col, a) => { if (a <= 0.005) return; const g = lc.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, 'rgba(' + col + ',' + Math.min(1, a).toFixed(3) + ')'); g.addColorStop(1, 'rgba(' + col + ',0)'); lc.fillStyle = g; lc.fillRect(x - r, y - r, 2 * r, 2 * r); };
      const C = TH.lit || LIT0, col = (v, a, b) => (typeof v === 'function' ? v(a, b) : v);   // the theme's colours of light
      scene.zones.forEach((z) => {
        if (z.kind === 'servers') glow(z.x + z.w / 2, z.y + z.h / 2, z.w * 0.6, C.server, 0.3 * k);
        else glow(z.x + z.w / 2, z.y + z.h / 2, Math.max(z.w, z.h) * 0.6, C.zone, 0.32 * k);
      });
      scene.desks.forEach((d) => d.seats.forEach((s) => {
        const o = owners[s.zone + ':' + s.slot];
        if (!o) return;
        const kit = kitOf(s, o);
        if (kit.lamp) glow(kit.lamp.x, kit.lamp.y + 6, 36, col(C.lamp, s, o), 0.95 * kl);
        if (o.state === 'work' || o.state === 'think') glow(s.x, s.desk.y + (s.side ? 24 : 6), 24, col(C.mon, o, s), 0.5 * k);
      }));
      scene.windows.forEach((w) => glow(w.x + 16, 34, 30, C.win, 0.22 * k));
      if (scene.fire) glow(scene.fire.x, scene.fire.y + 14, 72, C.fire, (0.85 + 0.12 * Math.sin(t * 9) + 0.08 * Math.sin(t * 23.7)) * kl);
      if (scene.fish) glow(scene.fish.x, scene.fish.y, 26, C.fish, 0.45 * kl);
      if (xmas()) {
        if (scene.xtree) {
          const o = scene.xtree;
          glow(o.x + o.w / 2, o.foot - 22, 34, '255,206,130', 0.55 * kl);
          treeLights(o).forEach(([x, y], i) => { if (twinkle(t, i + 40)) glow(x + 1, y + 1, 7, '255,190,120', 0.5 * kl); });
        }
        scene.windows.forEach((w) => glow(w.x + 16, 5, 22, '255,200,140', 0.3 * k));
      }
      holidayGlows(glow, k, kl, t);
      scene.lamps.forEach((l, i) => {
        if (l.kind === 'pendant') { glow(l.x, l.y + 24, 42, col(C.pend, l, i), 0.95 * kl); glow(l.x, l.y + 3, 12, col(C.pendCore, l, i), 0.8 * kl); }
        else glow(l.x, l.foot - 18, 46, col(C.floor, l, i), 0.9 * kl);
      });
      if (TH.glows) TH.glows(glow, k, kl, t);
      scene.racks.forEach((r) => glow(r.x + 8, r.y + 22, 22, r.s.status === 'up' ? '90,230,140' : r.s.status === 'down' ? '255,80,70' : '240,200,90', 0.45 * k));
      people.forEach((p) => { if (p.state === 'wait' && p.mode === 'hand') glow(p.x, p.y - 12, 34, '255,180,80', 0.7 * k); });
      lc.globalCompositeOperation = 'source-over';
      return true;
    }

    function sprite(img, x, y) { if (img) ctx.drawImage(img, Math.round(x), Math.round(y)); }
    // Neon: the people again over the night's light and the signs' glow, opaque and at their own colours, with a rim of
    // light one pixel wide around what shows of them. What stands in front of a person (a desk, a chair) still hides them:
    // the pass draws everything in its order, people over and the rest rubbing out, at the art's own pixels.
    // Only the box around the people is worked on, and the items before the first person in the order, which cannot hide
    // anyone, are left out: the same pixels as before, to the last one. The rim and the people go to the screen as two
    // pictures (put together first, a few pixels came out one level off).
    let topPass = false, plCv = null, plCtx = null, rawCv = null, rawCtx = null, rimCv = null, rimCtx = null, glowCv = null, glowCtx = null, topBox = null;
    function peopleOnTop(items) {
      const w = scene.w, h = scene.h;
      if (!plCv || plCv.width !== w || plCv.height !== h) {
        plCv = cv(w, h); plCtx = plCv.getContext('2d'); rawCv = cv(w, h); rawCtx = rawCv.getContext('2d');
        rimCv = cv(w, h); rimCtx = rimCv.getContext('2d'); glowCv = cv(w, h); glowCtx = glowCv.getContext('2d'); topBox = null;
      }
      let x0 = w, y0 = h, x1 = 0, y1 = 0, first = -1;
      items.forEach((it, i) => {
        if (!it.person) return;
        if (first < 0) first = i;
        x0 = Math.min(x0, it.at.x - FW - 6); x1 = Math.max(x1, it.at.x + FW + 6); y0 = Math.min(y0, it.at.y - FH - 20); y1 = Math.max(y1, it.at.y + 20);
      });
      let box = null;
      if (first >= 0) { const bx = Math.max(0, Math.floor(x0)), by = Math.max(0, Math.floor(y0)); box = [bx, by, Math.min(w, Math.ceil(x1)) - bx, Math.min(h, Math.ceil(y1)) - by]; if (box[2] <= 0 || box[3] <= 0) box = null; }
      let clear = box || topBox;                                             // what the last frame drew, and what this one will
      if (box && topBox) { const cx = Math.min(box[0], topBox[0]), cy = Math.min(box[1], topBox[1]); clear = [cx, cy, Math.max(box[0] + box[2], topBox[0] + topBox[2]) - cx, Math.max(box[1] + box[3], topBox[1] + topBox[3]) - cy]; }
      [plCtx, rawCtx, rimCtx, glowCtx].forEach((c) => { c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; c.imageSmoothingEnabled = false; if (clear) c.clearRect(clear[0], clear[1], clear[2], clear[3]); });
      topBox = box;
      if (!box) return;
      const [bx, by, bw, bh] = box, keep = ctx;
      topPass = true;
      try {
        ctx = plCtx;                                                       // what shows of each person
        plCtx.save(); plCtx.beginPath(); plCtx.rect(bx, by, bw, bh); plCtx.clip();
        for (let i = first; i < items.length; i++) { const it = items[i]; plCtx.globalCompositeOperation = it.person ? 'source-over' : 'destination-out'; it.f(); }
        plCtx.restore(); plCtx.globalCompositeOperation = 'source-over';
        ctx = rawCtx;                                                      // and the whole of them, hidden parts too
        items.forEach((it) => { if (it.person) it.f(); });
      } finally { ctx = keep; topPass = false; }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) rimCtx.drawImage(plCv, bx, by, bw, bh, bx + dx, by + dy, bw, bh);
      rimCtx.globalCompositeOperation = 'source-in'; rimCtx.fillStyle = TH.rim || '#6fe8ff'; rimCtx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
      rimCtx.globalCompositeOperation = 'destination-out'; rimCtx.drawImage(rawCv, bx, by, bw, bh, bx, by, bw, bh);   // never over a person, nor along a desk that cuts one
      rimCtx.globalCompositeOperation = 'source-over';
      glowCtx.filter = 'blur(1.5px)'; glowCtx.drawImage(rimCv, bx, by, bw, bh, bx, by, bw, bh); glowCtx.filter = 'none';
      glowCtx.globalCompositeOperation = 'destination-out'; glowCtx.drawImage(rawCv, bx, by, bw, bh, bx, by, bw, bh); glowCtx.globalCompositeOperation = 'source-over';
      ctx.save(); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      ctx.imageSmoothingEnabled = true; ctx.globalAlpha = 0.7; ctx.drawImage(glowCv, bx, by, bw, bh, bx, by, bw, bh);
      ctx.imageSmoothingEnabled = false; ctx.globalAlpha = 1; ctx.drawImage(rimCv, bx, by, bw, bh, bx, by, bw, bh); ctx.drawImage(plCv, bx, by, bw, bh, bx, by, bw, bh);
      ctx.restore();
    }
    function shadow(x, y, w) { ctx.fillStyle = PAL.shadow; ctx.fillRect(Math.round(x - w / 2 + 1), Math.round(y - 2), w - 2, 1); ctx.fillRect(Math.round(x - w / 2), Math.round(y - 1), w, 2); ctx.fillRect(Math.round(x - w / 2 + 1), Math.round(y + 1), w - 2, 1); }

    // frames: breathing and blinking where the set has them, so nobody stands frozen
    function idleCol(p, t) { const c = COL.idle; if (!c) return COL.stand; const k = Math.floor(t * 4 + (hash(p.id) % 9)) % (c.length + 4); return c[Math.min(k, c.length - 1)]; }
    function drawChar(p, t) {
      const walking = p.mode === 'walk';
      let row = p.dir === 'left' ? 'right' : p.dir, flip = p.dir === 'left', col = COL.stand, dy = 0, seated = false;
      if (walking) col = COL.walk[Math.floor((p.walkT || 0) * (A.walkFps || 8)) % COL.walk.length];
      else if (p.mode === 'sitSide') { row = 'right'; flip = p.face === 'left'; col = COL.sit ? COL.sit[Math.floor(t * 3 + hash(p.id) % 5) % COL.sit.length] : COL.stand; seated = true; }
      else if (p.mode === 'sit' || p.mode === 'rest') {
        seated = true; row = p.face === 'down' ? 'down' : 'up'; flip = false;
        if (COL.idle) col = idleCol(p, t);
        else if (p.mode === 'rest' || p.state === 'think') col = COL.seated;
        else if (p.action === 'read' || p.action === 'web' || p.action === 'browser') col = COL.read[Math.floor(t * 2) % 2];
        else col = COL.type[Math.floor(t * 5.5 + hash(p.id) % 3) % 2];
        dy = p.face === 'down' ? 0 : A.chairOver ? 3 : 6;
      } else if (p.mode === 'phone' && COL.phone) { row = 'down'; flip = false; col = COL.phone[Math.floor(t * 5) % COL.phone.length]; }
      else col = idleCol(p, t);
      const sx = col * FW, sy = p.look * 96 + ROW[row] * FH;
      const x = Math.round(p.x - FW / 2), y = Math.round(p.y - FH + dy);
      if (!seated && !topPass) softShadow(p.x, p.y, 14);
      ctx.save();
      if (p.dim) ctx.globalAlpha = 0.55;
      if (flip) { ctx.translate(x + FW, y); ctx.scale(-1, 1); ctx.drawImage(castImg, sx, sy, FW, FH, 0, 0, FW, FH); }
      else ctx.drawImage(castImg, sx, sy, FW, FH, x, y, FW, FH);
      ctx.restore();
      if (p.mode === 'hand') {
        const w = Math.floor(t * 3.2) % 2;
        ctx.fillStyle = skinOf[p.look]; ctx.fillRect(x + 13, y + 12, 3, 2); ctx.fillRect(x + 14 + w, y - 2, 2, 14); ctx.fillRect(x + 13 + w, y - 5, 4, 4);
        ctx.fillStyle = '#0000003a'; ctx.fillRect(x + 15 + w, y - 2, 1, 14); ctx.fillRect(x + 13 + w, y - 2, 1, 1);
      } else if (p.state === 'think' && seated && A.chairOver && (row === 'down' || row === 'up')) {
        // thinking: a hand at the temple (the far side: the monitor hides the chin) or on the back of the head, now and then a tap
        const tap = !reduce && Math.floor(t * 1.5 + hash(p.id) % 7) % 5 === 0 ? 1 : 0, hx = x + (row === 'down' ? 12 : 10), hy = y + (row === 'down' ? 15 : 11) - tap;
        ctx.fillStyle = '#3a3a50'; ctx.fillRect(hx, hy, 4, 4);                   // the set's own outline colour
        ctx.fillStyle = skinOf[p.look]; ctx.fillRect(hx + 1, hy + 1, 2, 2);
      } else if (p.mode === 'coffee' && p.dir !== 'up') {
        ctx.fillStyle = '#f2efe6'; ctx.fillRect(x + 12, y + 17, 3, 4); ctx.fillStyle = '#6b4226'; ctx.fillRect(x + 12, y + 17, 3, 1);
        const s = Math.floor(t * 2) % 2; ctx.fillStyle = '#ffffff99'; ctx.fillRect(x + 12 + s, y + 14, 1, 2);
      } else if (p.mode === 'water') {                                       // a little watering can, drops on the leaves
        ctx.fillStyle = '#4f9a5a'; ctx.fillRect(x + 11, y + 17, 5, 4); ctx.fillRect(x + 15, y + 15, 2, 2); ctx.fillStyle = '#7cc488'; ctx.fillRect(x + 12, y + 17, 3, 1);
        ctx.fillStyle = '#8fd0ff'; const s = Math.floor(t * 6) % 3; ctx.fillRect(x + 17, y + 16 + s * 2, 1, 1); ctx.fillRect(x + 18, y + 18 + ((s + 1) % 3), 1, 1);
      } else if (p.mode === 'phone' && !COL.phone) {
        ctx.fillStyle = '#16181d'; ctx.fillRect(x + 11, y + 9, 2, 5); ctx.fillStyle = '#6fa8ff'; ctx.fillRect(x + 11, y + 10, 1, 3);
      } else if (p.mode === 'watch') {
        ctx.fillStyle = '#3b2a1ecc'; ctx.fillRect(x + 1, y - 4, 14, 3);
        ctx.fillStyle = '#8fe3a8'; ctx.fillRect(x + 2, y - 3, 3 + Math.floor((t * 2) % 10), 1);
      }
      if (p.mode === 'chat' && p.coffee && p.coffee.pair && p.coffee.pair.taken) {   // a little speech balloon, they take turns
        const o = people.get(p.coffee.pair.taken), right = p.coffee.face === 'right';
        if (o && o.mode === 'chat' && (Math.floor(t / 2.6) % 2 === 0) === right) {
          const bx = x + (right ? 10 : -6), by = y - 9;
          ctx.fillStyle = '#3b3446'; ctx.fillRect(bx, by, 12, 8); ctx.fillStyle = '#fff7e6'; ctx.fillRect(bx + 1, by + 1, 10, 6);
          ctx.fillStyle = '#3b3446'; for (let i = 0; i < 3; i++) if (Math.floor(t * 3) % 4 > i) ctx.fillRect(bx + 2 + i * 3, by + 4, 2, 1);
          ctx.fillStyle = '#fff7e6'; ctx.fillRect(bx + (right ? 2 : 8), by + 7, 2, 2);
        }
      }
      if (!walking && p.coffee && p.mode === p.coffee.pose && p.mode !== 'chat' && !reduce) {   // a little emote now and then: a heart, zZ, a star
        const cyc = (t + (hash(p.id) % 50) / 7) % 9;
        if (cyc < 1.8) {
          const lounge = p.coffee.room === 'lounge' && p.coffee.pose === 'sitSide', em = p.coffee.pose === 'book' ? imgs.UI_STAR : imgs.UI_HEART;
          const ey = y - 8 - Math.round(Math.min(1, cyc * 3) * 3), ex = x + 6;
          if (lounge) { ctx.fillStyle = '#3b3446'; ctx.fillRect(ex, ey, 5, 5); ctx.fillRect(ex + 5, ey - 5, 4, 4); ctx.fillStyle = '#fff7e6'; ctx.fillRect(ex + 1, ey + 1, 3, 1); ctx.fillRect(ex + 2, ey + 2, 1, 1); ctx.fillRect(ex + 1, ey + 3, 3, 1); ctx.fillRect(ex + 6, ey - 4, 2, 1); ctx.fillRect(ex + 6, ey - 3, 2, 1); }
          else if (em) ctx.drawImage(em, ex - 2, ey - em.height + 4);
        }
      }
    }

    // a helper: a little person half as tall, a yellow cap and a shirt in the team's colour; two frames of walking
    function drawBot(b, t) {
      const o = people.get(b.owner), team = rugOf(o ? o.zone : 'personal');
      const x = Math.round(b.x) - 4, y = Math.round(b.y), walking = b.mode === 'walk', ph = walking ? Math.floor(b.walkT * 8) % 2 : 0;
      const back = b.dir === 'up', side = b.dir === 'left' ? -1 : b.dir === 'right' ? 1 : 0, ink = '#3b2a1e';
      const R = (c, xx, yy, w, h) => { ctx.fillStyle = c; ctx.fillRect(x + xx, y + yy, w, h); };
      softShadow(b.x, b.y, 9);
      ctx.save();
      if (o && o.dim) ctx.globalAlpha = 0.55;
      const bob = walking ? 0 : (Math.floor(t * 1.6 + b.slot * 0.7) % 4 === 0 ? 1 : 0);   // breathing
      R(ink, 2, -3, 2, walking && ph ? 2 : 3); R(ink, 4, -3, 2, walking && !ph ? 2 : 3);    // legs
      R(ink, 1, -8 + bob, 6, 5); R(team[1], 2, -8 + bob, 4, 4); R(team[2], 2, -8 + bob, 4, 1);  // the shirt
      R(ink, 0, -7 + bob + (walking ? ph : 0), 1, 3); R(ink, 7, -7 + bob + (walking ? 1 - ph : 0), 1, 3);   // arms swing
      R(ink, 1, -14 + bob, 6, 6); R('#f3c9a0', 2, -13 + bob, 4, 4);                        // the head
      R('#f2c14e', 1, -15 + bob, 6, 2); R('#c8922a', 1, -14 + bob, 6, 1);                  // the cap
      if (side) R('#f2c14e', side > 0 ? 6 : 0, -14 + bob, 2, 1);                        // its peak
      if (!back) { if (side >= 0) R(ink, 4 + side, -11 + bob, 1, 1); if (side <= 0) R(ink, 3 + side, -11 + bob, 1, 1); }
      ctx.restore();
    }

    // a desk for two: the far person faces us over the back of a monitor, the near one sits with the back to us;
    // each brings their own things (a lamp, a mug, papers, a photo, a plant), a bit different per team
    const KIT = { hub: ['PAPERS_2', 'PHOTO_1'], flagship: ['PAPERS_3', 'PLANT_2'], fleet: ['PAPERS_3', 'PAPERS_1'], upstream: ['PHOTO_2', 'PAPERS_2'],
      programs: ['PHOTO_3', 'PAPERS_1'], content: ['PLANT_2', 'PHOTO_4'], career: ['PHOTO_1', 'PLANT_2'], personal: ['PHOTO_4', 'PAPERS_1'] };
    function kitOf(s, o) {
      if (s.kit && s.kit.id === o.id) return s.kit;
      const h = mix(hash(o.id + ':' + s.slot)), d = s.desk, side = s.side;
      const set = KIT[s.zone] || KIT.personal, left = set[h % 2], lamp = h % 3 !== 0;
      const kit = { id: o.id, items: [], lamp: null, mon: null, mug: null };
      const at = (img, x, foot) => { const i = imgs[img]; if (i) kit.items.push({ img, x: d.x + x, y: d.y + foot - i.height }); return i; };
      if (!side) {
        kit.mon = imgs[(h >>> 3) % 2 ? 'MON_BACK_2' : 'MON_BACK_1'] ? { img: (h >>> 3) % 2 ? 'MON_BACK_2' : 'MON_BACK_1', x: d.x + 17, foot: d.y + 16 } : null;
        at(left, 3, 15);
        if (lamp && at('LAMP_' + (1 + (h >>> 5) % 3), 32, 15)) kit.lamp = { x: d.x + 38, y: d.y + 2 };
        else kit.mug = { x: d.x + 34, foot: d.y + 15 };
      } else {
        const laptop = (h >>> 4) % 5 === 0;
        kit.mon = { img: laptop ? 'LAPTOP' : (h >>> 3) % 2 ? 'MON_FRONT_2' : 'MON_FRONT_1', x: d.x + 16, foot: d.y + 29 };
        if (!laptop) at('KEYBOARD', 16, 34);
        at(set[1 - (h % 2)], 3, 31);
        kit.mug = { x: d.x + 34, foot: d.y + 31 };
        if (lamp && !kit.mug) kit.lamp = { x: d.x + 38, y: d.y + 18 };
      }
      s.kit = kit;
      return kit;
    }
    // a monitor facing us shows what its session does: a page that scrolls in the browser or on the web, a page to read,
    // lines of code that grow while it edits, green output and a cursor in the terminal, an amber prompt while it waits
    // for him; dark when nobody works there. The screen is 12 x 7 art pixels inside the pack's animated monitor.
    const CODE = ['#7fd1ff', '#c3e88d', '#f78c6c', '#ffcb6b', '#c792ea', '#e6e6e6'];
    function screen(x, foot, o, on, t, i) {
      const im = imgs.A_SCREEN, [fw, n] = ANIM.A_SCREEN, y = foot - im.height, sx = x + 2, sy = y + 3, act = o.action, waits = o.state === 'wait';
      const web = on && (act === 'browser' || act === 'web');
      ctx.drawImage(im, web ? (Math.floor(t * 2.5 + i) % n) * fw : 0, 0, fw, im.height, x, y, fw, im.height);
      if (web || (on && act === 'read')) return;                                // the pack's own page
      ctx.fillStyle = on || waits ? '#1b2030' : '#232838'; ctx.fillRect(sx, sy, 12, 7);
      if (waits) { if (Math.floor(t * 2) % 2) { ctx.fillStyle = '#ffb347'; ctx.fillRect(sx + 1, sy + 3, 2, 1); ctx.fillRect(sx + 4, sy + 3, 4, 1); } return; }
      if (!on) return;
      if (o.state === 'tidy') {                                                // lines fold into the top one, a bar fills under them
        const k = reduce ? 0.5 : (t * 0.6 + i * 0.2) % 1;
        for (let r = 0; r < 3; r++) { const w = Math.max(1, Math.round((10 - r * 2) * (1 - k * (r + 1) / 3))); ctx.fillStyle = CODE[(hash(o.id) + r) % CODE.length]; ctx.fillRect(sx + 1, sy + 1 + Math.round(r * 2 * (1 - k)), w, 1); }
        ctx.fillStyle = '#ffd76a'; ctx.fillRect(sx + 1, sy + 6, Math.max(1, Math.round(10 * k)), 1);
        return;
      }
      const h = hash(o.id), step = Math.floor(t * (act === 'run' ? 3 : 1.4) + i);
      for (let r = 0; r < 3; r++) {                                            // three lines, scrolling up one at a time
        const k = step + r, len = 2 + ((h >>> (k % 13)) + k * 7) % 9;
        if (act === 'run') { ctx.fillStyle = k % 4 === 0 ? '#e6e6e6' : '#6fe39a'; ctx.fillRect(sx + 1, sy + 1 + r * 2, Math.min(10, len), 1); }
        else { const ind = (k % 3) * 2; ctx.fillStyle = CODE[(h + k) % CODE.length]; ctx.fillRect(sx + 1 + ind, sy + 1 + r * 2, Math.min(10 - ind, len), 1); }
      }
      if (act === 'run' && Math.floor(t * 3) % 2) { ctx.fillStyle = '#6fe39a'; ctx.fillRect(sx + 1, sy + 6, 2, 1); }   // the cursor
    }
    function tidyPapers(x, foot, t, i) {                                  // compacting: a pile of sheets squared up, one more lands on it
      const c = reduce ? 0 : (t * 0.9 + i * 0.37) % 1, n = 3 + Math.floor((t * 0.9 + i * 0.37) % 3);
      for (let k = 0; k < n; k++) { ctx.fillStyle = k % 2 ? '#e9e2d0' : '#f6f1e4'; ctx.fillRect(x + (k % 2), foot - 3 - k, 8, 2); }
      ctx.fillStyle = '#b9ae96'; ctx.fillRect(x, foot - 2, 9, 1);
      if (c < 0.6) { const sx = Math.round(x + 9 - c * 15), sy = Math.round(foot - 6 - n - Math.sin(c * Math.PI / 0.6) * 4); ctx.fillStyle = '#fbf8ee'; ctx.fillRect(sx, sy, 7, 2); ctx.fillStyle = '#9aa7b8'; ctx.fillRect(sx + 1, sy, 4, 1); }
    }
    function drawDesk(d, t, owners) {
      const dk = imgs.DESK_FRONT;
      if (dk) { ctx.fillStyle = PAL.shadow; ctx.fillRect(d.x + 3, d.y + 37, 42, 3); sprite(dk, d.x + Math.round((48 - dk.width) / 2), d.y + 40 - dk.height); }
      if (TH.partition) TH.partition(d);
      d.seats.forEach((s) => {
        const o = owners[s.zone + ':' + s.slot], on = o && (o.state === 'work' || o.state === 'think' || o.state === 'tidy');
        if (s.side && TH.divider) TH.divider(d);                              // between the far place and the near one
        if (!imgs.MON_FRONT_1) {                                              // the free set: a computer and a mug on the near side
          if (s.side && TH.monitor) crt(d.x + 16, d.y + 30, 1, o || { id: '', state: 'away' }, !!on, t, d.i);
          else if (s.side) {
            const pc = on ? imgs['PC_FRONT_ON_' + (1 + Math.floor(t * 2.2 + d.i) % 3)] : imgs.PC_FRONT_OFF;
            if (pc) sprite(pc, d.x + 16, d.y + 30 - pc.height);
          }
          if (o && o.state === 'tidy') tidyPapers(d.x + (s.side ? 33 : 5), d.y + (s.side ? 28 : 13), t, d.i);
          if (o) { ctx.fillStyle = '#f4efe6'; ctx.fillRect(d.x + 37, d.y + (s.side ? 22 : 6), 4, 4); ctx.fillStyle = ['#c8452f', '#3f7fbf', '#4f9a5a', '#d49a2a'][hash(o.id) % 4]; ctx.fillRect(d.x + 37, d.y + (s.side ? 23 : 7), 4, 2); }
          return;
        }
        if (!o) {                                                              // an empty place: a switched-off monitor, nothing else
          if (TH.monitor) { crt(d.x + (s.side ? 16 : 17), d.y + (s.side ? 29 : 16), s.side, { id: '', state: 'away' }, false, t, d.i); return; }
          if (s.side && imgs.A_SCREEN) { screen(d.x + 16, d.y + 29, { id: '', state: 'away' }, false, t, d.i); return; }
          const m = imgs[s.side ? 'MON_FRONT_1' : 'MON_BACK_1'];
          sprite(m, d.x + 17, d.y + (s.side ? 29 : 16) - m.height);
          if (s.side) { ctx.fillStyle = '#232838'; ctx.fillRect(d.x + 19, d.y + 29 - m.height + 2, 11, 7); }
          return;
        }
        const kit = kitOf(s, o);
        kit.items.forEach((it) => sprite(imgs[it.img], it.x, it.y));
        if (kit.mon && TH.monitor) crt(kit.mon.x, kit.mon.foot, s.side, o, on, t, d.i);
        else if (kit.mon && s.side && kit.mon.img !== 'LAPTOP' && imgs.A_SCREEN) screen(kit.mon.x, kit.mon.foot, o, on, t, d.i);
        else if (kit.mon && imgs[kit.mon.img]) {
          const m = imgs[kit.mon.img];
          sprite(m, kit.mon.x, kit.mon.foot - m.height);
          if (s.side && !on && kit.mon.img !== 'LAPTOP') { ctx.fillStyle = '#232838'; ctx.fillRect(kit.mon.x + 2, kit.mon.foot - m.height + 2, 11, 7); }
          else if (s.side && on && Math.floor(t * 2 + d.i) % 3 === 0) { ctx.fillStyle = 'rgba(255,255,255,.45)'; ctx.fillRect(kit.mon.x + 4, kit.mon.foot - m.height + 4 + Math.floor(t * 3) % 4, 6, 1); }
        }
        if (kit.mug && imgs.A_COFFEE) {                                       // a mug; it steams while its owner works
          const f = on ? Math.floor(t * 3 + d.i) % ANIM.A_COFFEE[1] : 0, fw = ANIM.A_COFFEE[0], im = imgs.A_COFFEE;
          ctx.drawImage(im, f * fw, 0, fw, im.height, kit.mug.x, kit.mug.foot - im.height + 2, fw, im.height);
        }
        if (o.state === 'wait') { ctx.fillStyle = Math.floor(t * 3) % 2 ? '#ffb347' : '#c8702a'; ctx.fillRect(d.x + 30, d.y + (s.side ? 15 : 0), 2, 2); }
        if (o.state === 'tidy') tidyPapers(d.x + (s.side ? 33 : 5), d.y + (s.side ? 28 : 13), t, d.i);   // over the desk's own things
      });
    }
    function drawFarChair(s) { const c = imgs.CHAIR_FRONT; if (c) sprite(c, s.x - Math.round(c.width / 2), s.y - 1 - c.height); }
    function drawNearChair(s, over) {
      const c = imgs.CHAIR_BACK;
      if (!c) { sprite(imgs.WOODEN_CHAIR_BACK, s.x - 8, s.y - 26); return; }
      const x = s.x - Math.round(c.width / 2), y = s.y + 6 - c.height;
      if (!over) { sprite(c, x, y); return; }
      const cut = Math.round(c.height * 0.55);                                 // the seat in front of a seated person hides the legs
      ctx.drawImage(c, 0, cut, c.width, c.height - cut, x, y + cut, c.width, c.height - cut);
    }

    // furniture, animated where the set animates it: the stove, the fish, the clock, the fridge and sink when used, the racks
    function drawObj(o, t) {
      const img = imgs[o.img];
      if (TH.obj && TH.obj(o, t)) { objMarks(o, t, o.anim === 'wall' && ANIM.A_WALL ? ANIM.A_WALL[0] : 16); return; }   // the era's own machine, the same marks on it
      if (!img) { if (o.anim === 'server' && o.real) rackFallback(o, t); return; }
      const an = ANIM[o.img];
      if (!an) {
        ctx.drawImage(img, o.x, o.y);
        if (o.anim === 'printer') { ctx.fillStyle = Math.floor(t * 1.5 + o.x) % 4 === 0 ? '#ffb347' : '#6fe39a'; ctx.fillRect(o.x + Math.round(o.w * 0.68), o.y + Math.round(o.h * 0.42), 1, 1); }
        return;
      }
      const fw = an[0], n = an[1];
      let f = 0;
      if (o.anim === 'loop') f = Math.floor(t * (o.fps || 4) + (o.phase || 0)) % n;
      else if (o.anim === 'steam') f = Math.floor(t * 3 + (o.phase || 0)) % n;
      else if (o.anim === 'server') { const r = o.real ? scene.racks.find((q) => q.obj === o) : null; f = r && r.s.status === 'down' ? 0 : Math.floor(t * 2.5 + (o.phase || 0) * 7) % n; }
      else if (o.anim === 'wall') f = Math.floor(t * 2) % n;
      else if (o.anim === 'fridge' || o.anim === 'sink') {
        const p = o.spot && o.spot.taken ? people.get(o.spot.taken) : null, here = p && p.mode === o.anim;
        if (o.anim === 'fridge') { o.k = Math.max(0, Math.min(n - 2, (o.k || 0) + (here ? 0.5 : -0.5))); f = Math.round(o.k); }
        else f = here ? 1 + Math.floor(t * 6) % (n - 1) : 0;
      }
      ctx.drawImage(img, f * fw, 0, fw, o.h, o.x, o.y, fw, o.h);
      objMarks(o, t, fw);
    }
    function objMarks(o, t, fw) {                                             // a server down: the watch desk flashes red, its rack goes dark
      if (o.anim === 'wall' && scene.racks.some((r) => r.s.status === 'down') && Math.floor(t * 2) % 2) {   // a server down: the wall flashes red
        ctx.fillStyle = 'rgba(255,60,60,.38)'; ctx.fillRect(o.x + 2, o.y + 2, fw - 4, Math.round(o.h * 0.62));
      }
      if (o.anim === 'server' && o.real) {                                     // the real racks carry their state on top
        const r = scene.racks.find((q) => q.obj === o), st = r ? r.s.status : 'unknown';
        if (st === 'down') { ctx.fillStyle = 'rgba(10,10,14,.55)'; ctx.fillRect(o.x, o.y, fw, o.h); }
        ctx.fillStyle = st === 'down' ? (Math.floor(t * 2) % 2 ? '#ff4b4b' : '#661c1c') : st === 'up' ? '#3ddc84' : st === 'silent' ? '#e3c15f' : '#7b8190';
        ctx.fillRect(o.x + 5, o.y - 3, 6, 2);
      }
    }
    function rackFallback(o, t) {                                            // the free set has no racks: a drawn one with its state
      const r = scene.racks.find((q) => q.obj === o), st = r ? r.s.status : 'unknown', x = o.x, y = o.foot - 32;
      ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(x + 1, y + 31, 16, 3);
      ctx.fillStyle = st === 'down' ? '#1b1d22' : '#2b303a'; ctx.fillRect(x, y, 16, 32);
      ctx.fillStyle = '#14171d'; ctx.fillRect(x + 1, y + 1, 14, 30);
      for (let i = 0; i < 5; i++) {
        ctx.fillStyle = st === 'down' ? '#23262e' : '#3e4658'; ctx.fillRect(x + 2, y + 3 + i * 5, 12, 3);
        if (st === 'up') { ctx.fillStyle = Math.floor(t * 3 + i * 7) % 4 === 0 ? '#c8ffdc' : '#3ddc84'; ctx.fillRect(x + 3, y + 4 + i * 5, 2, 1); }
        else if (st === 'silent') { ctx.fillStyle = '#c9a640'; ctx.fillRect(x + 3, y + 4 + i * 5, 2, 1); }
      }
      ctx.fillStyle = st === 'down' ? (Math.floor(t * 2) % 2 ? '#ff4b4b' : '#661c1c') : st === 'up' ? '#3ddc84' : st === 'silent' ? '#e3c15f' : '#7b8190';
      ctx.fillRect(x + 5, y - 3, 6, 2);
    }
    function drawPendant(l) {                                             // a lamp on a cord over a table
      const x = l.x, y = l.y;
      ctx.fillStyle = 'rgba(40,24,14,.5)'; ctx.fillRect(x, y - 26, 1, 24);
      ctx.fillStyle = '#3b2416'; ctx.fillRect(x - 3, y - 3, 7, 1); ctx.fillRect(x - 5, y - 2, 11, 1); ctx.fillRect(x - 6, y - 1, 13, 5);
      ctx.fillStyle = '#c8843e'; ctx.fillRect(x - 5, y - 1, 11, 4); ctx.fillStyle = '#e8a75e'; ctx.fillRect(x - 4, y - 1, 9, 1); ctx.fillRect(x - 2, y - 2, 5, 1);
      ctx.fillStyle = '#fff1b8'; ctx.fillRect(x - 3, y + 3, 7, 1); ctx.fillRect(x - 1, y + 4, 3, 1);
    }
    function drawFloorLamp(l) {                                           // a standing lamp with a cloth shade
      const x = l.x, f = l.foot;
      ctx.fillStyle = 'rgba(40,20,8,.3)'; ctx.fillRect(x - 4, f - 1, 9, 2);
      ctx.fillStyle = '#2b1d14'; ctx.fillRect(x - 3, f - 2, 7, 2); ctx.fillStyle = '#3b2a1e'; ctx.fillRect(x, f - 20, 1, 18);
      ctx.fillStyle = '#3b2416'; ctx.fillRect(x - 4, f - 28, 9, 1); ctx.fillRect(x - 5, f - 27, 11, 8);
      ctx.fillStyle = '#f0d9a8'; ctx.fillRect(x - 4, f - 26, 9, 6); ctx.fillStyle = '#e2c084'; ctx.fillRect(x - 4, f - 21, 9, 1); ctx.fillStyle = '#fff4d0'; ctx.fillRect(x - 3, f - 26, 2, 4);
    }
    function drawCat(c, t) {
      const img = imgs.A_CAT;
      if (!img || !ANIM.A_CAT) return;
      const fw = ANIM.A_CAT[0], n = ANIM.A_CAT[1], cyc = t % 7, f = reduce || cyc > 2 ? 0 : Math.floor(cyc * 6) % n;   // a swish of the tail, then still
      ctx.save();
      if (c.dir < 0) { ctx.translate(Math.round(c.x + fw / 2), c.y - img.height); ctx.scale(-1, 1); ctx.drawImage(img, f * fw, 0, fw, img.height, 0, 0, fw, img.height); }
      else ctx.drawImage(img, f * fw, 0, fw, img.height, Math.round(c.x - fw / 2), c.y - img.height, fw, img.height);
      ctx.restore();
    }

    // ----------------------------------------------------------- labels (screen space)
    const ICONS = {
      edit: ['     ##', '    ###', '   ### ', '  ###  ', ' ###   ', '##     ', '#      '],
      run: ['#######', '#     #', '# #   #', '#  #  #', '# # ###', '#     #', '#######'],
      browser: ['#######', '# # # #', '#######', '#     #', '#     #', '#     #', '#######'],
      web: ['  ###  ', ' # # # ', '#######', '#  #  #', '#######', ' # # # ', '  ###  '],
      read: ['       ', '### ###', '#  #  #', '#  #  #', '#  #  #', '### ###', '   #   '],
      agent: ['       ', ' #   # ', '### ###', ' #   # ', '       ', '## # ##', '## # ##'],
      think: ['       ', '       ', '       ', '# # # #', '       ', '       ', '       '],
      wait: ['  ##   ', '  ##   ', '  ##   ', '  ##   ', '       ', '  ##   ', '  ##   '],
      coffee: ['   #   ', '  #    ', '#####  ', '#   ## ', '#   ## ', '#####  ', ' ###   '],
      phone: ['       ', ' ##### ', '##   ##', '#     #', '  ###  ', ' ##### ', ' ##### '],
      home: ['   #   ', '  ###  ', ' ##### ', '#######', ' #   # ', ' # # # ', ' ##### '],
      done: ['       ', '      #', '     ##', '#   ## ', '## ##  ', ' ###   ', '  #    '],
    };
    function icon(name, x, y, u, col) {
      const m = ICONS[name] || ICONS.run;
      ctx.fillStyle = col;
      for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) if (m[r][c] === '#') ctx.fillRect(Math.round(x + c * u), Math.round(y + r * u), Math.ceil(u), Math.ceil(u));
    }
    function panel(x, y, w, h, fill, border, b, shadowA) {
      x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
      if (shadowA) { ctx.fillStyle = 'rgba(40,20,10,' + shadowA + ')'; ctx.fillRect(x + b, y + h, w - b, b); ctx.fillRect(x + w, y + b, b, h); }
      ctx.fillStyle = border; ctx.fillRect(x + b, y, w - 2 * b, h); ctx.fillRect(x, y + b, w, h - 2 * b);
      ctx.fillStyle = fill; ctx.fillRect(x + b, y + b, w - 2 * b, h - 2 * b);
    }

    function setFont(px) { ctx.font = px + 'px OfficePixel, monospace'; ctx.wordSpacing = Math.round(-px * 0.375) + 'px'; }   // the font's space is a whole cell wide
    function text(str, x, y, px, color, align) {
      setFont(px); ctx.textAlign = align || 'left'; ctx.fillStyle = color; ctx.fillText(str, Math.round(x), Math.round(y));
    }

    const SPOT_ICON = { coffee: 'coffee', sink: 'coffee', fridge: 'coffee', cooler: 'coffee', sitSide: 'coffee', book: 'read', print: 'browser', water: 'think', chat: 'agent' };
    const inMeeting = (p) => p.meetSeat && (p.state === 'work' || p.state === 'think');
    function liveKey(p) {
      if (p.leaving || p.state === 'away') return 'home';
      if (p.state === 'wait') return 'wait';
      if (inMeeting(p)) return 'agent';
      if (p.state === 'think') return 'think';
      if (p.state === 'tidy') return 'read';
      if (p.state === 'phone') return 'phone';
      if (p.state === 'watch') return 'run';
      if (p.state === 'idle') return p.coffee ? SPOT_ICON[p.coffee.pose] || 'coffee' : 'think';
      return ICONS[p.action] ? p.action : 'run';
    }
    function bubbleText(p) {
      if (p.leaving || p.state === 'away') return LIVE.away;
      if (p.state === 'wait') return p.live || LIVE[p.wait === 'permission' ? 'permission' : 'input'];
      if (inMeeting(p)) return LIVE.meet;
      if (p.live) return p.live;
      if (p.state === 'think') return LIVE.think;
      if (p.state === 'tidy') return LIVE.tidy;
      if (p.state === 'watch') return LIVE.run_wait;
      if (p.state === 'phone') return LIVE.other_wait;
      if (p.state === 'idle') {
        if (!p.coffee) return LIVE.rest;
        const s = p.coffee;
        const lines = IDLE_LINES[s.pose === 'sitSide' ? (s.room === 'lounge' ? 'lounge' : 'table') : s.pose] || [LIVE.coffee];
        return lines[(p.visits || 0) % lines.length];
      }
      return LIVE[p.action] || LIVE.other;
    }
    const rank = (p) => (p.state === 'wait' ? 0 : p.state === 'work' || p.state === 'think' || p.state === 'tidy' ? 1 : p.leaving || p.state === 'away' ? 2
      : p.state === 'phone' || p.state === 'watch' ? 2 : p.coffee ? 3 : 4);
    const byRank = (a, b2) => rank(a) - rank(b2) || (a.id < b2.id ? -1 : a.id > b2.id ? 1 : 0);
    const UI = { fill: '#241a26f2', edge: '#0d0910', trim: '#8f7aa6', name: '#fff4d6', dim: '#cdbfd8',
      work: '#a8e6a3', wait: '#ffc46b', soft: '#9fd3ff', home: '#e3cfae', gold: '#ffd76a' };
    function trim(x, y, w, h, b, col) {                                   // a thin inner line: the game-window frame
      ctx.fillStyle = col; x = Math.round(x + b * 2); y = Math.round(y + b * 2); w = Math.round(w - b * 4); h = Math.round(h - b * 4);
      ctx.fillRect(x, y, w, b); ctx.fillRect(x, y + h - b, w, b); ctx.fillRect(x, y, b, h); ctx.fillRect(x + w - b, y, b, h);
    }

    // the dialog box at the bottom: one session at a time tells what it is doing (its `now`), typed out like a game line
    const spot = { id: null, page: 0, t0: 0, typing: false, last: new Map(), cur: null };
    const events = [], queue = [];                                          // the feed (newest first) and the lines still to say
    const labelOf = (k) => U[k] || LIVE3[k] || k;                         // events keep a key, words come from the current language
    function note(p, label, kind, at) {
      const e = { id: p.id, name: displayName(p), label, kind, t: at || Date.now(), text: label === 'step' ? p.doing : '' };
      events.unshift(e); events.sort((a, b2) => b2.t - a.t); if (events.length > 40) events.length = 40;
      for (let i = events.length - 1; i >= 0; i--) if (Date.now() - events[i].t > 43200000) events.splice(i, 1);   // half a day is enough
      if (at) return;                                                        // seeded from the first snapshot: the feed only
      p.lastNote = e.t;
      if (p.name || kind === 'wait') { queue.push(e); if (queue.length > 8) queue.splice(0, queue.length - 8); }
    }
    let hoverId = null, hoverT0 = 0;
    const pageCache = new Map();
    function pagesOf(p, width, f, body) {
      const key = p.id + '|' + width + '|' + f + '|' + body;
      let pages = pageCache.get(key);
      if (pages) return pages;
      if (pageCache.size > 200) pageCache.clear();
      setFont(f);
      const words = String(body).replace(/\s+/g, ' ').trim().split(' ');
      const lines = []; let cur = '';
      words.forEach((w) => { const next = cur ? cur + ' ' + w : w; if (cur && ctx.measureText(next).width > width) { lines.push(cur); cur = w; } else cur = next; });
      if (cur) lines.push(cur);
      pages = [];
      for (let i = 0; i < lines.length; i += 2) pages.push(lines.slice(i, i + 2));
      pageCache.set(key, pages);
      return pages;
    }
    // ----------------------------------------------------------- UI: one pixel scale for every plate and every text
    // the UI pixel is the canvas height / 540, rounded: 2 on 1080p, 4 on 4K. The font is drawn at 8 px times it, plates at
    // their own pixels times it, so nothing blurs; [ and ] make the whole UI one step smaller or bigger (?ui=-1…3, remembered)
    let uiAdj = (() => {
      let v = 0;
      const q = /[?&]ui=(-?\d)/.exec(location.search);
      const tv = /SMART-?TV|Tizen|Web0S|webOS|BRAVIA|AFT[A-Z]|GoogleTV|Android TV|CrKey|HbbTV|NetCast|VIDAA|Roku/i.test(navigator.userAgent || '') ? 1 : 0;
      if (q) v = +q[1]; else { try { const raw = localStorage.getItem('office.ui'); v = raw == null ? tv : +raw; } catch (e) { v = tv; } }
      return Math.max(-2, Math.min(4, v || 0));
    })();
    // the UI goes with the zoom: at step 3 it is the screen's own size, smaller with the whole office, up to half as big again up close
    // (a phone held upright has no room for more); never under 2 on a real screen unless A- asks. A- A+ are his own steps on top
    function uiK(n = zoomN) {
      const own = vh < 660 ? 1 : Math.max(2, Math.round(vh / 540)), by = camOn() ? Math.min(tall() ? 1 : 1.5, Math.pow(1.12, n - 3)) : 1;
      return Math.max(1, Math.max(Math.min(own, 2), Math.round(own * by)) + uiAdj);
    }
    function hudH(k = uiK()) { return Math.round(k * 30 + vh * 0.012); }                 // the strip of counters at the top
    function tall() { return vh > vw * 1.1; }                                        // a phone or a tablet held upright
    function dialogHeight(k = uiK()) { return 46 * k + 8; }                               // a name line and two lines of text inside the frame
    function bottomH(k = uiK()) { return dialogHeight(k) * (tall() ? 2 : 1) + (tall() ? 4 * k : 0) + 16 * Math.max(1, k - 1) + 6 * k; }   // the dialog row, the credit line, margins

    function uiOn() { return !!(imgs.UI_PLATE && imgs.UI_FRAME); }
    const CORNER = { UI_FRAME: 7, UI_PLATE: 4, UI_PLATE_2: 4 };              // the corner of each 9-slice piece, in its own pixels
    function nine(key, x, y, w, h, u) {
      const img = imgs[key], c = CORNER[key] || 4, iw = img.width, ih = img.height, cu = c * u;
      x = Math.round(x); y = Math.round(y); w = Math.max(2 * cu, Math.round(w)); h = Math.max(2 * cu, Math.round(h));
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, c, c, iw - 2 * c, ih - 2 * c, x + cu, y + cu, w - 2 * cu, h - 2 * cu);
      ctx.drawImage(img, c, 0, iw - 2 * c, c, x + cu, y, w - 2 * cu, cu); ctx.drawImage(img, c, ih - c, iw - 2 * c, c, x + cu, y + h - cu, w - 2 * cu, cu);
      ctx.drawImage(img, 0, c, c, ih - 2 * c, x, y + cu, cu, h - 2 * cu); ctx.drawImage(img, iw - c, c, c, ih - 2 * c, x + w - cu, y + cu, cu, h - 2 * cu);
      ctx.drawImage(img, 0, 0, c, c, x, y, cu, cu); ctx.drawImage(img, iw - c, 0, c, c, x + w - cu, y, cu, cu);
      ctx.drawImage(img, 0, ih - c, c, c, x, y + h - cu, cu, cu); ctx.drawImage(img, iw - c, ih - c, c, c, x + w - cu, y + h - cu, cu, cu);
    }
    const LT = { name: '#24140a', dim: '#5a4630', body: '#24140a', work: '#1c5220', wait: '#922f08', soft: '#1a4674', home: '#5a3a1e', gold: '#6e3208', plate: '#c8ad8f' };
    function pal() { return uiOn() ? (TH.ui || LT) : { name: UI.name, dim: UI.dim, body: '#f3ecf7', work: UI.work, wait: UI.wait, soft: UI.soft, home: UI.home, gold: UI.gold, plate: '#241a26' }; }
    function plateKey(kind) { return kind === 'frame' ? 'UI_FRAME' : kind === 'plate2' && imgs.UI_PLATE_2 ? 'UI_PLATE_2' : 'UI_PLATE'; }
    function padOf(kind, u) { return !uiOn() ? { x: 4 * u, y: 3 * u } : kind === 'frame' ? { x: 8 * u, y: 7 * u } : { x: 5 * u, y: 4 * u }; }   // the frame's own thickness and a margin
    function plate(x, y, w, h, u, kind, fill, edge) {                       // a bubble, a tag, a sign: the set's plate, or a dark game window
      if (uiOn()) { ctx.fillStyle = 'rgba(30,15,5,.28)'; ctx.fillRect(Math.round(x + u), Math.round(y + 2 * u), Math.round(w), Math.round(h)); nine(plateKey(kind), x, y, w, h, u); }
      else panel(x, y, w, h, fill || 'rgba(36,26,38,.9)', edge || 'rgba(13,9,16,.9)', u, 0.3);
    }
    // a plate sized from its lines and its frame; lines: { s, f, col, icon?, sq?, ind? }. The font's baseline is the bottom of its
    // 8-row cell (capitals fill the top seven rows), so a line drawn at top + f fills exactly [top, top + f]
    function labelBox(lines, kind, u) {
      const pad = padOf(kind, u);
      let w = 0, h = 0;
      lines.forEach((l, i) => {
        setFont(l.f);
        l.w = ctx.measureText(l.s).width + (l.icon ? l.f * 1.25 : 0) + (l.sq ? l.f * 1.25 : 0) + (l.ind || 0);
        w = Math.max(w, l.w); h += l.f + (i ? 3 * u : 0);
      });
      return { w: Math.ceil(w + 2 * pad.x), h: Math.ceil(h + 2 * pad.y), pad };
    }
    function drawBox(box, lines, x, y, kind, u, align, fill, edge) {
      x = Math.round(x); y = Math.round(y);
      plate(x, y, box.w, box.h, u, kind, fill, edge);
      let ty = y + box.pad.y;
      lines.forEach((l, i) => {
        if (i) ty += 3 * u;
        let tx = (align === 'center' ? x + (box.w - l.w) / 2 : x + box.pad.x) + (l.ind || 0);
        if (l.sq) { const q = Math.round(l.f * 0.625); ctx.fillStyle = l.sq; ctx.fillRect(Math.round(tx), Math.round(ty + (l.f - q) / 2), q, q); tx += l.f * 1.25; }
        if (l.icon) { icon(l.icon, tx, ty, l.f / 8, l.col); tx += l.f * 1.25; }
        text(l.s, tx, ty + l.f, l.f, l.col);
        ty += l.f;
      });
    }
    function agoShort(ms) {
      const m = Math.floor(Math.max(0, ms) / 60000);
      const pre = U.agoPre || '';                                           // «hace 3 min», «vor 3 Min.»
      return m < 1 ? U.justNow : m < 60 ? pre + m + U.minAgo : m < 1440 ? pre + Math.floor(m / 60) + U.hAgo : pre + Math.floor(m / 1440) + U.dAgo;
    }
    function fitText(s, width, f) {
      setFont(f);
      if (ctx.measureText(s).width <= width) return s;
      let lo = 0, hi = s.length;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ctx.measureText(s.slice(0, mid) + '…').width <= width) lo = mid; else hi = mid - 1; }
      return s.slice(0, lo).replace(/[\s,;:.\-–—]+$/, '') + '…';
    }

    // the bottom row: a journal of the latest events on the right, always there; on the left a dialog box that slides in
    // only while somebody has something to say (an event, or their turn once in ten minutes) and slides away after
    const dlg = { vis: 0, t: 0 };
    function phraseKey(p, label) {                                          // the event, else what the session is doing now
      if (label) return label === 'works' ? 'other' : label;
      if (p.leaving || p.state === 'away') return 'left';
      if (p.state === 'wait') return p.wait === 'permission' ? 'waitPerm' : 'waitYou';
      if (p.state === 'think') return 'think';
      if (p.state === 'tidy') return 'tidy';
      if (p.state === 'work') return PHRASES[p.action] ? p.action : 'other';
      if (p.state === 'phone') return 'waitOthers';
      if (p.state === 'watch') return 'waitRun';
      return 'rests';
    }
    function stepOf(p, key) {                                               // a phrase from the session's own step, in the step's language
      const last = Date.now() - (p.lastDoingAt || 0) < 1800000 ? p.lastDoing : '';   // a step finished before its turn in the dialog still counts
      const fk = STEP_FRAME[key], s = key === 'done' || key === 'step' ? p.doing || last : p.doing;
      if (!fk || !s) return '';
      const sl = scriptOf(s), fl = LANG === 'ru' || sl === 'ru' ? 'ru' : FRAMES[LANG] ? LANG : 'en';
      p.saidStep = (p.saidStep || 0) + 1;
      p.stepLang = sl;                                                      // for the voice: a Russian screen never reads an English step
      const line = (F) => {
        const v = F[fk] || FRAMES.en[fk], out = v[(hash(p.id) + p.saidStep) % v.length] + ended(lowFirst(s));
        const then = p.next && (fk === 'now' || fk === 'new') && p.saidStep % 2 ? ' ' + F.then + ended(lowFirst(p.next)) : '';
        return then && out.length + then.length <= 150 ? out + then : out;  // and what comes after, every other time, while it fits a clip
      };
      p.sayStep = VOICED[LANG] ? null : line(FRAMES[sl === 'ru' ? 'ru' : 'en']);   // a screen without voices: aloud the same line in a voice's language
      return line(FRAMES[fl]);
    }
    function plainOf(p, key) {                                              // the next stock phrase for this kind of work, so it does not repeat itself
      const v = PHRASES[key];
      if (!v || !v.length) return '';
      p.said = p.said == null ? hash(p.id) % v.length : p.said + 1;
      return v[p.said % v.length];
    }
    function phraseOf(p, label) {                                           // the session's step, else the stock phrase
      p.stepLang = null;
      return stepOf(p, phraseKey(p, label)) || plainOf(p, phraseKey(p, label));
    }
    // the map's line: long, written for the map, as fresh as the watcher's last round. It shows in the dialog at most once in
    // 15 minutes for a session (or when it changes), never aloud, and with its date when it is more than two days old
    const MAP_EVERY = 900000, MAP_STALE_D = 2, MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mapShown = new Map();
    function staleOf(p) {                                                   // '' when fresh or undated, else «с 24.11» / "since Nov 24"
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.updated || '');
      if (!m) return '';
      const at = Date.UTC(+m[1], +m[2] - 1, +m[3]), now = new Date(), today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      if ((today - at) / 86400000 <= MAP_STALE_D) return '';
      if (U.datePat) return U.since + U.datePat.replace('{d}', +m[3]).replace('{m}', +m[2]).replace('{M}', (U.mon || MON)[+m[2] - 1]) + (U.sinceEnd || '');
      return U.since + (LANG === 'ru' ? m[3] + '.' + m[2] : MON[+m[2] - 1] + ' ' + +m[3]);
    }
    function mapLineOf(p) { const st = staleOf(p); return p.now ? (st ? st + ': ' + p.now : p.now) : ''; }
    const mapDue = (p, now) => !!p.now && now - (mapShown.has(p.id) ? mapShown.get(p.id) : -1e12) >= MAP_EVERY;
    function textOf(p, label, phrase, now) {                                // what the dialog types for this turn
      if (p.now && (label === 'newMap' || (!label && mapDue(p, now)))) { mapShown.set(p.id, now); return mapLineOf(p); }
      const waits = label === 'waitYou' || label === 'waitPerm' || (!label && p.state === 'wait');
      return phrase + (waits && p.note && !staleOf(p) ? ' ' + p.note : '');   // what it needs, from the map, while that is fresh
    }
    const headOf = (s) => s.split(/\s*(?::|—|–|·|\(|\|)\s*/)[0];
    function sayName(p, lang) {                                             // the name as a voice says it: no dashes or long numbers, and short
      const full = displayName(p), head = headOf(full);                     // (before a colon) unless someone else here shares that start
      const twin = head !== full.split(/\s*(?:—|–|·|\(|\|)\s*/)[0] && [...people.values()].some((q) => q !== p && !q.leaving && headOf(displayName(q)) === head);
      let s = (twin ? full.split(/\s*(?:—|–|·|\(|\|)\s*/)[0].replace(/\s*:\s*/g, ', ') : head)
        .replace(/[-_]+/g, ' ').replace(/\s*#?\d{3,}\b/g, '').replace(/\s+/g, ' ').trim().replace(/[,;]$/, '');
      s = s.split(' ').slice(0, 6).join(' ');
      return lang === 'en' && scriptOf(s) === 'ru' ? s.split(' ').map(termWord).join(' ') : s;
    }
    const voiceLang = (s) => (LANG === 'ru' ? 'ru' : scriptOf(s));        // a Russian screen: a Russian voice; else the phrase's own
    function spokenOf(p, phrase, key) {                                     // aloud: always who, then what; never the comings and goings alone
      p.sayLang = null;
      if (!VOICED[LANG]) {                                                  // Spanish, German, ... on screen: the voices speak English (a Russian step, Russian)
        const v = I18N.en.phrases[key], said = p.stepLang ? p.sayStep : v && v.length ? v[(p.said || 0) % v.length] : '';
        if (!said || (QUIET.has(key) && !(p.doing && STEP_FRAME[key]))) return '';
        p.sayLang = scriptOf(said);
        const nm = sayName(p, p.sayLang);
        return nm ? nm + '. ' + said : said;
      }
      const en = LANG === 'ru' && p.stepLang === 'en';                      // an English step on a Russian screen: its kind of work instead
      const k = en && !PHRASES[key] ? phraseKey(p, null) : key, said = en ? plainOf(p, k) : phrase;
      if (!said || (QUIET.has(k) && !(!en && p.doing && STEP_FRAME[k]))) return '';
      const nm = sayName(p, voiceLang(said));
      return nm ? nm + '. ' + said : said;
    }
    function drawDialog(t) {
      const now = t * 1000, wall = Date.now(), k = uiK(), u = k, C = pal(), lit = uiOn();
      const dt = Math.min(0.1, Math.max(0, t - (dlg.t || t))); dlg.t = t;
      const f = 8 * k, f1 = 8 * (k + 1), dh = dialogHeight(), m = 6 * k, yb = vh - bottomH() + 2 * k;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      // the journal
      const stack = tall(), feedW = stack ? vw - 2 * m : Math.round(Math.min(vw * 0.34, f * 44)), fx0 = vw - m - feedW, fp = padOf('plate', u), fw = feedW - 2 * fp.x;
      plate(fx0, yb, feedW, dh, u, 'plate', '#1c141ef4', UI.edge);
      text(U.recent, fx0 + fp.x, yb + fp.y + f, f, C.dim);
      const pitch = f + 2 * u, rows = Math.max(1, Math.floor((dh - 2 * fp.y - f) / pitch)), fy = yb + fp.y + f + 2 * u;
      if (!events.length) text(U.quietFeed, fx0 + fp.x, fy + f, f, C.dim);
      events.slice(0, rows).forEach((e, i) => {                              // the name as the model has it now; the stored one only for people gone
        const pr = people.get(e.id), nm = pr ? displayName(pr) : e.name, pre = agoShort(wall - e.t) + ' · ', post = ' — ' + (e.text ? lowFirst(e.text) : labelOf(e.label));
        setFont(f); const room = fw - ctx.measureText(pre + post).width;      // the name gives way, the event stays whole
        text(fitText(pre + fitText(nm, Math.max(f * 3, room), f) + post, fw, f), fx0 + fp.x, fy + i * pitch + f, f, e.kind === 'wait' ? C.wait : C.body);
      });
      // who speaks: the pointer's person, else the next event, else someone not heard for ten minutes
      let p = hoverId ? people.get(hoverId) : null, label = null;
      if (p && !p.name) p = null;
      spot.typing = false;
      if (!p) {
        if (!spot.cur) {
          let e = null;
          while (queue.length && !e) { const q = queue.shift(); if (people.get(q.id) && wall - q.t < 600000) e = q; }
          if (e) spot.cur = { id: e.id, label: e.label };
          else {
            const cands = [];
            people.forEach((c) => {                                         // a turn: something live to say, or a map line due again
              if (c.name && c.seat && !c.leaving && c.state !== 'away' && (c.state !== 'idle' || mapDue(c, now)) && now - (spot.last.get(c.id) || -1e12) > 600000) cands.push(c);
            });
            cands.sort(byRank);
            spot.cur = cands.length ? { id: cands[0].id, label: null } : null;
          }
          spot.t0 = now + 250; spot.page = 0;
          if (spot.cur) spot.last.set(spot.cur.id, now);
          const sp = spot.cur && people.get(spot.cur.id);
          spot.phrase = sp ? phraseOf(sp, spot.cur.label) : '';
          spot.text = sp ? textOf(sp, spot.cur.label, spot.phrase, now) : '';
          const line = sp ? spokenOf(sp, spot.phrase, phraseKey(sp, spot.cur.label)) : '', lang = (sp && sp.sayLang) || voiceLang(spot.phrase);
          if (line) sayHooks.forEach((f) => { try { f(sp.id, line, lang); } catch (e) { /* a voice never stops the page */ } });
          if (spot.last.size > 500) spot.last.clear();
        }
        p = spot.cur ? people.get(spot.cur.id) : null;
        if (spot.cur && !p) spot.cur = null;
        label = spot.cur ? spot.cur.label : null;
      }
      spot.id = p ? p.id : null;
      const want = p ? 1 : 0;
      dlg.vis = reduce ? want : dlg.vis + (want - dlg.vis) * Math.min(1, dt * 9);
      if (Math.abs(want - dlg.vis) < 0.02) dlg.vis = want; else spot.typing = true;   // keep the frame rate up while it slides
      if (dlg.vis <= 0) return;
      const yd = stack ? yb + dh + 4 * k : yb;                               // upright: the dialog under the journal
      const x = m, w = stack ? vw - 2 * m : fx0 - 2 * k - x, y = Math.round(yd + (1 - dlg.vis) * (1 - dlg.vis) * (vh - yd)), pad = padOf('frame', u);
      if (lit) { ctx.fillStyle = 'rgba(30,15,5,.35)'; ctx.fillRect(x + 2 * u, y + 2 * u, w, dh); nine('UI_FRAME', x, y, w, dh, u); }
      else { panel(x, y, w, dh, '#1c141ef4', UI.edge, u * 2, 0.35); trim(x, y, w, dh, u, '#c9a46a'); }
      if (!p) return;
      // portrait: the person's own sprite, a front-facing bust on the colour of their team
      const top = y + pad.y, ph = dh - 2 * pad.y, px0 = x + pad.x;
      if (lit) { nine('UI_PLATE', px0, top, ph, ph, u); ctx.fillStyle = rugOf(p.zone)[0]; ctx.fillRect(px0 + 2 * u, top + 2 * u, ph - 4 * u, ph - 5 * u); }
      else panel(px0, top, ph, ph, rugOf(p.zone)[1], UI.edge, u, 0);
      ctx.imageSmoothingEnabled = false;
      if (faceImg && lookSlot.has(p.id)) {                                   // a talking head from the Portrait Generator: it talks while the line types
        const [bx, by, bw, bh] = PG.box || [0, 0, 32, PG.h], kk = Math.max(1, Math.floor((ph - 6 * u) / bh)), fr = spot.talk && !reduce ? Math.floor(t * 8) % PG.frames : 0;
        ctx.drawImage(faceImg, fr * 32 + bx, p.look * PG.h + by, bw, bh, Math.round(px0 + (ph - bw * kk) / 2), Math.round(top + (ph - u - bh * kk) / 2), bw * kk, bh * kk);
      } else {
        const head = A.headTop != null ? A.headTop : (A.chairOver ? 8 : 4), srcH = 20, kk = Math.max(1, Math.floor((ph - 5 * u) / srcH));
        ctx.drawImage(castImg, COL.stand * FW, p.look * 96 + ROW.down * FH + head, FW, srcH, Math.round(px0 + (ph - FW * kk) / 2), top + ph - 3 * u - srcH * kk, FW * kk, srcH * kk);
      }
      // the name, what they do, then their line from the map: two lines a page, typed out
      const tx = px0 + ph + 5 * u, tw = x + w - pad.x - tx;
      const act = label ? labelOf(label) : bubbleText(p), acol = p.state === 'wait' ? C.wait : C.work;
      setFont(f); const aw = ctx.measureText(act).width + f * 2.5;
      const nm = fitText(displayName(p), Math.max(tw * 0.35, tw - aw), f1);
      text(nm, tx, top + f1, f1, C.gold);
      setFont(f1); const nw = ctx.measureText(nm).width;
      icon(liveKey(p), tx + nw + f, top + f1 - f, f / 8, acol);
      text(fitText(act, tw - nw - f * 2.5, f), tx + nw + f * 2.25, top + f1, f, acol);
      const hovering = p.id === hoverId, body = hovering ? mapLineOf(p) || bubbleText(p) : spot.text || '';   // a pointer reads the whole line
      const pages = body ? pagesOf(p, tw, f, body) : [];
      const page = hovering ? Math.floor((now - hoverT0) / 6000) % Math.max(1, pages.length) : Math.min(spot.page, Math.max(0, pages.length - 1));
      const lines = pages[page] || [], total = lines.reduce((s, l) => s + l.length, 0);
      const cps = 40, typed = reduce || hovering ? total : Math.max(0, Math.floor((now - spot.t0) / 1000 * cps));
      let left = typed;
      lines.forEach((l, i) => {
        const shown = l.slice(0, Math.max(0, Math.min(l.length, left))); left -= l.length;
        if (shown) text(shown, tx, top + f1 + 4 * u + i * (f + 4 * u) + f, f, C.body);
      });
      spot.talk = typed < total;                                             // the portrait talks on the next frame
      if (typed < total) spot.typing = true;
      else {
        if (spot.page + 1 < pages.length && Math.floor(t * 2) % 2) {         // the blinking "more" arrow of a game dialog
          const ax = x + w - pad.x - 3 * u, ay = y + dh - pad.y - 2 * u;
          ctx.fillStyle = C.gold; ctx.fillRect(ax - 3 * u, ay - 2 * u, 6 * u, u); ctx.fillRect(ax - 2 * u, ay - u, 4 * u, u); ctx.fillRect(ax - u, ay, 2 * u, u);
        }
        if (!hovering && now - spot.t0 > total / cps * 1000 + 5000 + total * 30) {
          if (spot.page + 1 < pages.length) { spot.page++; spot.t0 = now; }
          else { spot.cur = null; spot.page = 0; }
        }
      }
    }

    // signs, tags and bubbles; nothing is drawn over something already placed: a tag moves or steps aside, a bubble looks for room
    function drawLabels(t) {
      const S = scale * dpr;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const k = uiK(), u = k, fs = 8 * k, C = pal(), lit = uiOn(), lp = lit && !TH.ui, INK = TH.ui ? TH.ui.ink : '#3b3446', FR = TH.ui ? TH.ui.frame : '#c8843e';   // lp: light plates, dark words
      const placed = [], g = 2 * k;
      const hit = (x, y, w, h) => placed.some((r) => x < r.x + r.w + g && x + w + g > r.x && y < r.y + r.h + g && y + h + g > r.y);
      const wx = (x) => offX * dpr + x * S, wy = (y) => offY * dpr + y * S;
      const onScreen = (x, y) => x > -fs * 6 && x < vw + fs * 6 && y > -fs * 6 && y < vh + fs * 6;
      const top = hudH() + g;
      const fit = (x, w) => Math.max(g, Math.min(vw - w - g, x));
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, vw, vh - bottomH()); ctx.clip();   // nothing peeks out under the bottom row
      // room signs with the team colour; the server room has a board instead
      scene.zones.forEach((z) => {
        if (z.kind === 'servers') return;
        const x = wx(z.lx != null ? z.lx : z.x + 6), y = wy(z.ly != null ? z.ly : z.y + 4);
        if (!onScreen(x, y)) return;
        const lines = [{ s: zoneTitle(z.key).toUpperCase(), f: fs, col: lit ? C.name : '#fbe9c8', sq: z.kind === 'desks' ? rugOf(z.key)[1] : null }];
        const box = labelBox(lines, 'plate2', u);
        if (x < 0 || x + box.w > vw || hit(x, y, box.w, box.h)) return;      // a sign is whole or not there
        drawBox(box, lines, x, y, 'plate2', u, 'left', '#6b4329', '#3b2416');
        placed.push({ x: Math.round(x), y: Math.round(y), w: box.w, h: box.h });
      });
      // the server board: one plate, a line per server with a lamp, the trouble under its name
      const sz = scene.byKey.servers;
      if (sz && scene.racks.length) {
        const short = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? m + U.min : m < 2880 ? Math.round(m / 60) + U.h : Math.round(m / 1440) + U.d; };
        const lines = [{ s: (term(model.serversTitle) || ZONE_TITLES.servers).toUpperCase(), f: fs, col: lit ? C.dim : '#c3c9d4' }];
        scene.racks.forEach((r) => {
          const s = r.s, st = s.status;
          const lamp = st === 'up' ? '#2f9a4a' : st === 'down' ? '#c8321e' : st === 'silent' ? '#c79a1a' : '#8a8f9a';
          lines.push({ s: cut(term(s.label), 16), f: fs, col: lit ? C.name : '#eef2f8', sq: lamp });
          if (st === 'down' || st === 'silent') lines.push({ s: (st === 'down' ? U.down : U.silent) + (s.since ? ' · ' + short(model.now - s.since) : ''), f: fs, col: st === 'down' ? (lp ? '#b02a1a' : '#ff9a90') : (lp ? '#8a6a10' : '#f0d27a'), ind: fs * 1.25 });
          else if (st !== 'up') lines.push({ s: U.nodata, f: fs, col: lit ? C.dim : '#c3c9d4', ind: fs * 1.25 });
        });
        const box = labelBox(lines, 'plate', u), rx0 = wx(sz.x), rx1 = wx(sz.x + sz.w), seen = Math.min(vw, rx1) - Math.max(0, rx0);
        const x = fit(wx(sz.x + 4), box.w), y = wy(scene.racks[0].labelY != null ? scene.racks[0].labelY : sz.y + 24);
        if (seen > (rx1 - rx0) * 0.6 && y > top && y < vh) {                 // the board shows while most of the room is in view
           drawBox(box, lines, x, y, 'plate', u, 'left', '#262c35', '#11151a'); placed.push({ x: Math.round(x), y: Math.round(y), w: box.w, h: box.h }); }
      }
      // people: a plate over the head (name, what they do now) for those it matters for; a name tag for the rest
      const list = [];
      people.forEach((p) => { if (p.seat || p.leaving) list.push(p); });
      list.sort(byRank);
      const maxB = Math.max(3, Math.floor(vw * vh / (fs * fs * 1300)));   // a few bubbles; the rest wear name tags, the dialog box tells each in turn
      let bubbles = 0;
      list.forEach((p) => {
        const away = p.leaving || p.state === 'away';
        if (p.mode === 'walk' && !(away || p.state === 'wait' || p.coffee || p.state === 'work')) return;
        const seated = p.mode === 'sit' || p.mode === 'rest', facing = seated && p.face === 'down';   // the far side of a desk faces us, nothing lowers it
        const head = A.chairOver ? 9 : 4;
        const px = wx(p.x), headY = wy(p.y - FH + head + (seated && !facing ? (A.chairOver ? 3 : 6) : 0) - (p.mode === 'hand' ? 6 : 0));
        if (!onScreen(px, headY)) return;
        const nm = displayName(p);   // the map names a session; one without a row keeps its character's nickname
        const speaking = spot.id === p.id || hoverId === p.id;
        const tag = () => {                                                 // a name tag under the feet, or above the head, or one step lower
          if (p.mode === 'walk' || away) return;
          const lines = [{ s: cut(nm, 22), f: fs, col: C.name }], box = labelBox(lines, 'plate2', u);
          const feet = wy(p.y + (seated || p.mode === 'sitSide' ? 10 : 2)), over = headY - box.h - g;
          const cands = facing ? [over, feet, feet + box.h + g] : [feet, over, feet + box.h + g];
          const x = fit(px - box.w / 2, box.w), y = cands.find((yy) => yy >= top && !hit(x, yy, box.w, box.h));
          if (y == null) return;                                             // no room: the journal and the dialog still name them
          drawBox(box, lines, x, y, 'plate2', u, 'center');
          placed.push({ x, y: Math.round(y), w: box.w, h: box.h });
        };
        if (doneShown(p) && !speaking) {                                     // just finished: a little cloud with a tick, the name under the feet
          const lines = [{ s: LIVE.done, f: fs, col: C.work, icon: 'done' }], box = labelBox(lines, 'plate', u);
          const bx = Math.round(fit(px - box.w / 2, box.w)), by = Math.round(headY - box.h - 4 * u);
          if (by >= top && !hit(bx, by, box.w, box.h)) {
            drawBox(box, lines, bx, by, 'plate', u, 'left');
            placed.push({ x: bx, y: by, w: box.w, h: box.h });
            const tx = Math.round(Math.max(bx + box.pad.x, Math.min(bx + box.w - box.pad.x - 3 * u, px - 1.5 * u)));
            ctx.fillStyle = lit ? INK : UI.edge; ctx.fillRect(tx - u, by + box.h - u, 5 * u, u * 2); ctx.fillRect(tx, by + box.h + u, 3 * u, u);
            ctx.fillStyle = lit ? C.plate : '#241a26'; ctx.fillRect(tx, by + box.h - u * 2, 3 * u, u * 2);
          }
          tag(); return;
        }
        const wait = p.state === 'wait';
        const fresh = p.state === 'idle' && p.coffee && p.mode !== 'walk' && performance.now() - (p.arrived || 0) < 6000;
        if (!((rank(p) <= 2 || fresh) && bubbles < maxB) && !speaking && !wait) { tag(); return; }
        const col = wait ? C.wait : away ? C.home : (p.state === 'work' || p.state === 'think') ? C.work : C.soft;
        const kind = wait || speaking ? 'frame' : 'plate';
        const fin = doneShown(p);                                            // the one in the dialog box keeps its bubble; a tick there too
        const think = p.state === 'think' && !fin && !wait;                  // a thought: dots that come one by one, puffs instead of a tail
        const what = fin ? LIVE.done : bubbleText(p);
        const lines = [{ s: cut(nm, 26), f: fs, col: C.name }, { s: think ? what + '...' : what, f: fs, col: fin ? C.work : col, icon: fin ? 'done' : liveKey(p) }];
        const box = labelBox(lines, kind, u), bw = box.w, bh = box.h;
        if (think) lines[1] = Object.assign({}, lines[1], { s: what + '.'.repeat(reduce ? 3 : 1 + Math.floor(t * 2.5) % 3) });
        const bob = wait ? Math.round(Math.sin(t * 4) * u) : 0, baseY = headY - bh - 4 * u + bob;
        // above the head first, then shifted sideways, then one row higher; never far from its owner
        let pos = null;
        for (const up of [0, 1]) for (const side of [0, -0.55, 0.55]) {
          if (pos) break;
          const x = fit(px - bw / 2 + side * bw, bw), y = baseY - up * (bh + g);
          if (y >= top && !hit(x, y, bw, bh)) pos = [x, y];
        }
        if (!pos && !(wait || speaking)) { tag(); return; }
        if (!pos) pos = [fit(px - bw / 2, bw), Math.max(top, baseY)];
        const bx = Math.round(pos[0]), by = Math.round(pos[1]);
        bubbles++;
        placed.push({ x: bx, y: by, w: bw, h: bh });
        drawBox(box, lines, bx, by, kind, u, 'left', wait ? '#3a2316f2' : UI.fill, UI.edge);
        const tx = Math.round(Math.max(bx + box.pad.x, Math.min(bx + bw - box.pad.x - 3 * u, px - 1.5 * u)));   // the tail points at the head
        if (think) {                                                         // two little puffs down to the head, as a thought has
          const ink = lit ? INK : UI.edge, fill = lit ? C.plate : '#241a26';
          ctx.fillStyle = ink; ctx.fillRect(tx - u, by + bh + u, 6 * u, 5 * u); ctx.fillRect(tx + 2 * u, by + bh + 7 * u, 4 * u, 4 * u);
          ctx.fillStyle = fill; ctx.fillRect(tx, by + bh + 2 * u, 4 * u, 3 * u); ctx.fillRect(tx + 3 * u, by + bh + 8 * u, 2 * u, 2 * u);
        } else {
          ctx.fillStyle = lit ? INK : UI.edge; ctx.fillRect(tx - u, by + bh - u, 5 * u, u * 2); ctx.fillRect(tx, by + bh + u, 3 * u, u); ctx.fillRect(tx + u, by + bh + 2 * u, u, u);
          ctx.fillStyle = lit ? (kind === 'frame' ? FR : C.plate) : wait ? '#3a2316' : '#241a26'; ctx.fillRect(tx, by + bh - u * 2, 3 * u, u * 2); ctx.fillRect(tx + u, by + bh, u, u);
        }
        if (wait) {                                                          // a bouncing badge so the eye finds who waits
          const r = 7 * u, cx = bx + bw - 3 * u, cy = by - 2 * u + Math.round(Math.abs(Math.sin(t * 5)) * -u * 2);
          panel(cx - r, cy - r, r * 2, r * 2, '#e8682a', '#7a2e0e', u, 0.3);
          icon('wait', cx - 3.5 * u, cy - 3.5 * u, u, '#fff4dc');
        } else if (speaking) {                                               // the one who talks in the dialog box below
          const ax = bx + bw / 2, ay = by - 4 * u + Math.round(Math.abs(Math.sin(t * 4)) * -u);
          ctx.fillStyle = lit ? FR : UI.gold; ctx.fillRect(ax - 2 * u, ay, 4 * u, u); ctx.fillRect(ax - u, ay + u, 2 * u, u);
        }
      });
      // helpers: no names, one tag per desk, and the count past three
      const tagged = new Set();
      bots.forEach((b) => {
        const o = people.get(b.owner);
        if (!o || b.leaving || b.mode === 'walk') return;
        const bx = wx(b.x), by = wy(b.y);
        if (!onScreen(bx, by)) return;
        if (b.slot === BOT_MAX - 1 && o.helpers > BOT_MAX) {
          const lines = [{ s: '+' + (o.helpers - BOT_MAX), f: fs, col: C.name }], box = labelBox(lines, 'plate2', u);
          const x = fit(bx - box.w / 2, box.w), y = wy(b.y - 17) - box.h;
          if (y >= top && !hit(x, y, box.w, box.h)) { drawBox(box, lines, x, y, 'plate2', u, 'center'); placed.push({ x: Math.round(x), y: Math.round(y), w: box.w, h: box.h }); }
        }
        if (tagged.has(b.owner)) return;
        tagged.add(b.owner);
        const lines = [{ s: U.helper, f: fs, col: C.dim }], box = labelBox(lines, 'plate2', u);
        const x = fit(bx - box.w / 2, box.w), y = wy(b.y + 2);
        if (y >= top && !hit(x, y, box.w, box.h)) { drawBox(box, lines, x, y, 'plate2', u, 'center'); placed.push({ x: Math.round(x), y: Math.round(y), w: box.w, h: box.h }); }
      });
      ctx.restore();
    }

    function credit() {
      if (!A.credit) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const f = 8 * Math.max(1, uiK() - 1);
      text(LANG === 'ru' ? A.credit : A.credit.replace('Графика', 'Art'), vw - 6 * uiK(), vh - f * 0.6, f, 'rgba(251,233,200,.75)', 'right');
    }

    // ----------------------------------------------------------- the wire: what left the machines, as it came in
    // the last accepted datagrams with their own fields (the event, the kind of tool or the wait), each one's size and how
    // late it came, and the totals since the service started. The page already has all of it from the snapshot; nothing
    // else is asked for. I (Ш), the button or ?wire=1 shows it; the browser keeps the choice
    let wireOn = (() => {
      const q = /[?&]wire=([01])/.exec(location.search);
      if (q) return q[1] === '1';
      try { return localStorage.getItem('office.wire') === '1'; } catch (e) { return false; }
    })();
    me.wireToggle = function () {
      wireOn = !wireOn;
      try { localStorage.setItem('office.wire', wireOn ? '1' : '0'); } catch (e) { /* kept for the visit */ }
      cam.banner = { t0: performance.now(), quick: true, text: wireOn ? U.wireOn : U.wireOff };
      return wireOn;
    };
    me.wireState = () => wireOn;
    me.roomTitle = (k) => zoneTitle(k);                                     // tests: a room's sign
    let dayStats = null;
    me.setStats = (d) => { dayStats = d && typeof d === 'object' ? d : null; };
    function spanOf(ms) { const m = Math.max(1, Math.round(ms / 60000)); return m < 120 ? m + U.min : m < 2880 ? Math.round(m / 60) + U.h : Math.round(m / 1440) + U.d; }
    function wireRows(wire, wall) {                                         // the lines of the panel, newest datagram first (tests read them too)
      const rows = [], num = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, U.thou || (LANG === 'ru' ? ' ' : ','));
      const kb = wire.bytes < 10240 ? (wire.bytes / 1024).toFixed(1) : num(Math.round(wire.bytes / 1024));
      rows.push({ s: num(wire.accepted) + ' ' + plural(wire.accepted, U.wireDg) + ' · ' + kb + ' KB · ' + U.wireFor + spanOf(wall - (wire.since || wall))
        + (wire.refused ? ' · ' + U.wireRefused + num(wire.refused) : ''), k: 'sum' });
      const recent = (wire.recent || []).slice(-8).reverse();
      if (!recent.length) rows.push({ s: U.wireNone, k: 'dim' });
      recent.forEach((d) => {
        const pr = people.get(d.sid), what = d.ev + (d.kind ? ' ' + d.kind : '') + (d.wait ? ' ' + d.wait : '');
        const sec = Math.max(0, Math.round((wall - d.at) / 1000));
        rows.push({ ago: sec < 60 ? sec + U.wireSec : agoShort(wall - d.at), name: pr ? displayName(pr) : '', post: ' — ' + what + ' · ' + d.bytes + ' B · ' + d.delay + ' ms', k: d.wait ? 'wait' : 'row' });
      });
      rows.push({ s: U.wireFields, k: 'dim', gap: true });
      rows.push({ s: U.wireNever, k: 'never' });
      const st = dayStats;                                                   // today's anonymous counts (/api/stats), when the page has them
      if (st && st.day) {
        const n = st.sessions_active || 0, w = (st.waits_for_you || {}), ws = (w.seconds || []).slice().sort((a, b) => a - b);
        const tools = Object.values(st.events_by_kind || {}).reduce((a, b) => a + (+b || 0), 0), dl = st.delivery_ms || {};
        const med = ws.length ? ws[Math.floor((ws.length - 1) / 2)] : null, wn = w.count || 0;
        rows.push({ s: U.wireToday, k: 'head' });
        rows.push({ s: num(n) + ' ' + plural(n, U.wireSess) + ' · ' + num(tools) + ' ' + plural(tools, U.wireTools)
          + (st.compactions ? ' · ' + num(st.compactions) + ' ' + plural(st.compactions, U.wireCompact) : ''), k: 'sum' });
        rows.push({ s: U.wireWaited + num(wn) + ' ' + plural(wn, U.wireTimes) + (med != null ? ', ' + U.wireMedian + med + U.wireSec : ''), k: 'sum' });
        if (dl.p50 != null) rows.push({ s: U.wireDelivery + 'p50 ' + dl.p50 + ' ms, p95 ' + dl.p95 + ' ms', k: 'sum' });
      }
      return rows;
    }
    me.wireRows = () => (model && model.wire ? wireRows(model.wire, Date.now()).map((r) => r.s || (r.ago + (r.name ? ' · ' + r.name : '') + r.post)) : null);
    function wrapLines(str, width, f) {                                     // words onto as many lines as they need
      setFont(f);
      const out = []; let cur = '';
      String(str).split(' ').forEach((w) => {
        const t = cur ? cur + ' ' + w : w;
        if (ctx.measureText(t).width <= width) { cur = t; return; }
        if (cur && ctx.measureText(w).width <= width) { out.push(cur); cur = w; return; }
        [...w].forEach((ch, i) => { const tt = cur + (i === 0 && cur ? ' ' : '') + ch; if (cur && ctx.measureText(tt).width > width) { out.push(cur); cur = ch; } else cur = tt; });   // a word too long for a line: by characters
      });
      if (cur) out.push(cur);
      return out;
    }
    function drawWire() {
      const wire = model && model.wire;
      if (!wireOn || !wire) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const k = uiK(), u = k, C = pal(), f = 8 * k, m = 6 * k, fp = padOf('plate', u), pitch = f + 2 * u;
      const W = Math.round(Math.min(vw * 0.42, f * 54)), x0 = vw - m - W, tw = W - 2 * fp.x, lines = [{ s: U.wireTitle, col: C.gold }];
      wireRows(wire, Date.now()).forEach((r) => {
        const col = r.k === 'dim' ? C.dim : r.k === 'head' ? C.gold : r.k === 'never' ? C.work : r.k === 'wait' ? C.wait : C.body;
        if (r.s) { wrapLines(r.s, tw, f).forEach((s1, i) => lines.push({ s: s1, col, gap: i === 0 && (r.gap || r.k === 'head') })); return; }
        const pre = r.ago + (r.name ? ' · ' : '');
        setFont(f); const room = tw - ctx.measureText(pre + r.post).width;    // the name gives way, the datagram stays whole
        lines.push({ s: fitText(pre + (r.name ? fitText(r.name, Math.max(f * 3, room), f) : '') + r.post, tw, f), col });
      });
      const gaps = lines.filter((l) => l.gap).length, H = 2 * fp.y + f + (lines.length - 1) * pitch + gaps * 3 * u, y0 = hudH() + m;
      plate(x0, y0, W, H, u, 'plate', '#1c141ef4', UI.edge);
      let y = y0 + fp.y + f - pitch;
      lines.forEach((l) => { y += pitch + (l.gap ? 3 * u : 0); text(l.s, x0 + fp.x, y, f, l.col); });
    }

    function ago(ms) {
      const m = Math.max(0, Math.round(ms / 60000));
      if (m < 1) return 'меньше минуты';
      if (m < 60) return m + ' мин';
      const h = Math.floor(m / 60);
      if (h < 48) return h + ' ч ' + (m % 60) + ' мин';
      return Math.floor(h / 24) + ' дн';
    }

    function draw(t, now) {
      ctx = ctx0;                                                            // a frame that failed half-way never keeps the world canvas
      themeSync();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = TH.voidCol || '#1e1712'; ctx.fillRect(0, 0, vw, vh);
      if (!scene) return;
      ctx.imageSmoothingEnabled = false;
      const S = scale * dpr;
      let k = 1;                                                           // a fractional scale: the world goes to the next whole one first
      if (S > 1 && Math.abs(S - Math.round(S)) > 0.01 && !opts.overview) {
        k = Math.ceil(S) / S;
        const w = Math.ceil(vw * k), hh = Math.ceil(vh * k);
        if (!wcv || wcv.width !== w || wcv.height !== hh) { wcv = document.createElement('canvas'); wcv.width = w; wcv.height = hh; wctx = wcv.getContext('2d'); }
        ctx = wctx; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, hh); ctx.imageSmoothingEnabled = false;
      }
      ctx.setTransform(S * k, 0, 0, S * k, offX * dpr * k, offY * dpr * k);
      if (!scene.bg) scene.bg = renderBg();
      ctx.drawImage(scene.bg, 0, 0);
      const h = skyHour(hourNow()), L = TH.daylight ? TH.daylight(h) : daylight(h);
      drawWindows(L, t, h);
      const items = [];
      const owners = {};
      people.forEach((p) => { if (p.seat && !p.leaving) owners[p.zone + ':' + p.slot] = p; });
      const C = cal(), xm = C.has('xmas'), foot = FOOT.some((k) => C.has(k));
      scene.objs.forEach((o) => items.push({ y: o.foot, f: () => { if (xm && o === scene.xtree) drawTree(o, t); else drawObj(o, t); if (foot && o === scene.xtree) drawHolidayFoot(o, t, C); } }));
      scene.desks.forEach((d) => {
        const s0 = d.seats[0], s1 = d.seats[1], o1 = owners[d.zone + ':' + s1.slot];
        items.push({ y: d.y + 40, f: () => drawDesk(d, t, owners) });
        items.push({ y: s0.y - 3, f: () => drawFarChair(s0) });
        items.push({ y: s1.y - 1, f: () => drawNearChair(s1, false) });
        if (o1 && A.chairOver && (o1.mode === 'sit' || o1.mode === 'rest') && Math.abs(o1.y - s1.y) < 1) items.push({ y: s1.y + 1, f: () => drawNearChair(s1, true) });
        if (o1 && hash(o1.id) % 3 === 0 && imgs.BACKPACK_1) { const b = imgs['BACKPACK_' + (1 + (hash(o1.id) >>> 4) % 4)]; items.push({ y: s1.y + 5, f: () => sprite(b, s1.x + 9, s1.y + 5 - b.height) }); }
      });
      people.forEach((p) => {
        if (p.state === 'wait' && p.mode === 'hand') items.push({ y: 0, f: () => {
          const a = 0.14 + 0.06 * Math.sin(t * 2.2);
          const g = ctx.createRadialGradient(p.x, p.y - 12, 2, p.x, p.y - 12, 34);
          g.addColorStop(0, 'rgba(255,190,90,' + (a * 2) + ')'); g.addColorStop(1, 'rgba(255,190,90,0)');
          ctx.fillStyle = g; ctx.fillRect(p.x - 36, p.y - 50, 72, 72); } });
      });
      people.forEach((p) => { if (p.seat || p.leaving) items.push({ y: p.y + 0.5, person: true, at: p, f: () => drawChar(p, t) }); });
      bots.forEach((b) => items.push({ y: b.y + 0.4, person: true, at: b, f: () => drawBot(b, t) }));
      if (scene.cat) items.push({ y: scene.cat.y, f: () => drawCat(scene.cat, t) });
      scene.lamps.forEach((l, i) => { if (l.kind === 'floor') items.push({ y: l.foot, f: () => (TH.floorLamp ? TH.floorLamp(l, i) : drawFloorLamp(l)) }); });
      if (TH.items) TH.items(items, t);
      items.sort((a, b) => a.y - b.y).forEach((it) => it.f());
      scene.lamps.forEach((l, i) => { if (l.kind === 'pendant') (TH.pendant ? TH.pendant(l, i) : drawPendant(l)); });
      drawBeams(L, h, t, owners);
      if (drawLight(L, t, owners) || L.amb[2] < 250) {
        ctx.save(); ctx.globalCompositeOperation = 'multiply'; ctx.imageSmoothingEnabled = true; ctx.drawImage(lightCv, 0, 0); ctx.restore();
      }
      if (A.cozy === 2 && camOn()) warmth(L, t, owners);
      if (TH.emit) TH.emit(t);
      if (TH.peopleOnTop) peopleOnTop(items);
      if (k !== 1) {                                                       // shrink the whole-number world onto the screen, smoothly
        ctx = ctx0; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingEnabled = true;
        ctx.drawImage(wcv, 0, 0, wcv.width / k, wcv.height / k); ctx.imageSmoothingEnabled = false;
      }
      if (A.cozy === 2 && camOn()) vignette();
      banner(now);
      drawLabels(t);
      drawDialog(t);
      drawWire();
      jumpFx();
      credit();                                                              // the art's credit stays readable, a jump included
    }

    // ----------------------------------------------------------- camera, warm light, soft shadows
    // the TV looks closely at two or three rooms (16-17 tiles high), glides to whoever waits for him first,
    // then from one busy place to the next; the portfolio map keeps the whole building
    const cam = { x: 0, y: 0, tx: 0, ty: 0, init: false, until: 0, key: null, i: 0, seen: new Set() };
    // zoom: a step is about 12 %, eased; 0 is the whole building. The default step (3) is a whole number of screen pixels per art
    // pixel: 3 on 1080p, 6 on 4K, the same view; a step near a whole number takes it
    const ZMAX = 14;
    let zoomN = (() => {
      let v = null;
      const q = /[?&]zoom=(\d+)/.exec(location.search);
      if (q) v = +q[1]; else { try { const raw = localStorage.getItem('office.zoomN'); v = raw == null ? null : +raw; } catch (e) { v = null; } }
      if (v == null || isNaN(v)) return 3;
      return v > ZMAX ? (v >= 28 ? 2 : v >= 22 ? 3 : v >= 17 ? 6 : 9) : v;      // the old ?zoom=<tiles> still works
    })(), zoomAt = 0;
    function zoomScale(n = zoomN) {
      const fit = scene.fit || 1;
      if (!n) return fit;
      const fill = tall() && scene.h ? (vh - hudH(uiK(3)) - bottomH(uiK(3))) / scene.h : 0;   // device px per art px that fill the height
      const base = fill ? Math.max(1, fill) : Math.max(1, Math.round((scene.fitRef || fit) * dpr * 1.25));
      let d = base * Math.pow(1.12, n - 3);
      if (Math.abs(d - Math.round(d)) < d * 0.05) d = Math.round(d);
      return Math.max(fit, d / dpr);
    }
    function setZoom(d) {
      const t = performance.now();
      if (t - zoomAt < 90) return;                                           // a wheel sends many ticks
      zoomAt = t;
      let n = Math.max(0, Math.min(ZMAX, zoomN + d));
      if (scene) {                                                           // a step no larger than the whole building is not a step: the press would change nothing
        const same = (i) => zoomScale(i) <= zoomScale(0) * 1.005;
        if (d < 0 && same(n)) n = 0;
        while (d > 0 && n < ZMAX && same(n)) n++;
      }
      const k0 = uiK();
      zoomN = n;
      if (uiK() !== k0) { uiSize(); pageCache.clear(); }
      try { localStorage.setItem('office.zoomN', String(zoomN)); } catch (e) { /* a sandboxed page keeps it for the visit */ }
      cam.banner = { t0: t, quick: true, text: zoomN && scene ? U.zoom + '×' + +(zoomScale() * dpr).toFixed(2) : U.whole };
    }
    function uiSize() {                                                      // the page's own texts (the top bar) at the same UI pixel
      try { document.documentElement.style.setProperty('--office-ui', (8 * uiK() / dpr) + 'px'); window.dispatchEvent(new Event('officeui')); } catch (e) { /* no document styles: the canvas alone */ }
    }
    me.langNext = function () {                                             // the next language
      const codes = Object.keys(I18N), next = setLang(codes[(codes.indexOf(LANG) + 1) % codes.length]);
      cam.banner = { t0: performance.now(), text: I18N[next].name }; pageCache.clear();
    };
    me.uiBy = function (d) {                                                // the whole UI one step smaller or bigger
      uiAdj = Math.max(-2, Math.min(4, uiAdj + d));
      try { localStorage.setItem('office.ui', String(uiAdj)); } catch (err) { /* kept for the visit */ }
      me.resize(); pageCache.clear();
      cam.banner = { t0: performance.now(), quick: true, text: U.uiSize + uiK() };
    };
    me.say = function (text, ms) { cam.banner = { t0: performance.now(), quick: true, text, ms }; };   // a short note at the top, longer with ms
    me.zoomBy = function (d) { if (!camOn()) return; cam.anchor = null; zoomAt = 0; setZoom(d); };   // at the place the camera looks at
    window.addEventListener('keydown', (e) => {
      if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName || '')) return;
      const typed = e.altKey && !e.metaKey && (e.key === '[' || e.key === ']');   // German, French and Spanish keyboards type the brackets with Alt or AltGr
      if ((e.metaKey || e.ctrlKey || e.altKey) && !typed) {                  // the browser's zoom keys move the office as a whole; its other shortcuts are not ours
        if (e.altKey || !camOn()) return;
        if (e.key === '+' || e.key === '=') { e.preventDefault(); me.zoomBy(1); } else if (e.key === '-' || e.key === '_') { e.preventDefault(); me.zoomBy(-1); }
        else if (e.key === '0') me.zoomBy(3 - zoomN);                        // and the browser resets its own zoom too
        return;
      }
      if (e.key === 'l' || e.key === 'L' || e.key === 'д' || e.key === 'Д') me.langNext();
      else if (e.key === '[' || e.key === 'х') me.uiBy(-1);
      else if (e.key === ']' || e.key === 'ъ') me.uiBy(1);
      else if (e.key === '+' || e.key === '=' || e.key === 'PageUp') me.zoomBy(1);
      else if (e.key === '-' || e.key === '_' || e.key === 'PageDown') me.zoomBy(-1);
      else if (e.key === 'i' || e.key === 'I' || e.key === 'ш' || e.key === 'Ш') me.wireToggle();
      else if ((e.key === 't' || e.key === 'T' || e.key === 'е' || e.key === 'Е') && !e.officeTheme) { e.officeTheme = true; if (e.shiftKey) me.travelToggle(); else me.themeNext(); }
    });
    canvas.addEventListener('wheel', (e) => {                               // the wheel zooms at the pointer: the spot under it stays under it
      if (!camOn() || !scene) return;
      e.preventDefault();
      const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top, before = zoomN;
      setZoom(e.deltaY > 0 ? -1 : 1);
      if (zoomN !== before) cam.anchor = { ax: (mx - offX) / scale, ay: (my - offY) / scale, mx, my, until: performance.now() + 45000 };   // then the camera stays there for a while
    }, { passive: false });
    function camOn() { return (A.cozy === 2 || tall()) && !opts.overview && !(window.OfficeView && window.OfficeView.camera === false); }
    function camTargets() {
      const out = [];
      people.forEach((p) => { if (p.state === 'wait' && p.seat && !p.leaving) out.push({ key: 'w:' + p.id, x: p.x, y: p.y - 30, wait: true }); });
      const busy = {};
      people.forEach((p) => {
        if (p.leaving || !p.seat) return;
        const k = p.meetSeat ? 'meeting' : p.coffee ? p.coffee.room === 'work' ? p.zone : p.coffee.room : p.zone;
        busy[k] = (busy[k] || 0) + 1;
      });
      scene.zones.forEach((z) => { if (busy[z.key]) out.push({ key: 'z:' + z.key, x: z.x + z.w / 2, y: z.y + z.h / 2 - 8 }); });
      return out;
    }
    function updateCam(dt, now) {
      const W = vw / dpr, H = vh / dpr, hud = Math.round(hudH() / dpr), dlgTop = H - bottomH() / dpr;
      const zt = zoomScale();
      cam.z = cam.z && !reduce ? cam.z + (zt - cam.z) * (1 - Math.exp(-dt * 10)) : zt;
      if (Math.abs(zt - cam.z) < 0.01) cam.z = zt;
      const z = cam.z;
      const f = window.OfficeView && window.OfficeView.focus;
      const hold = (window.OfficeView && window.OfficeView.tourMs) || 20000;   // how long the camera stays at one place
      if (cam.anchor && (!zoomN || now > cam.anchor.until || camTargets().some((c) => c.wait && !cam.seen.has(c.key)))) cam.anchor = null;   // someone who starts waiting still comes first
      if (!zoomN) { cam.tx = scene.w / 2; cam.ty = scene.h / 2; cam.key = null; }   // the whole building: nothing to follow
      else if (cam.anchor) { const an = cam.anchor; cam.x = cam.tx = (W / 2 - an.mx) / z + an.ax; cam.y = cam.ty = ((hud + dlgTop) / 2 - an.my) / z + an.ay; }
      else if (f && typeof f === 'string') { const zz = scene.byKey[f]; if (zz) { cam.tx = zz.x + zz.w / 2; cam.ty = zz.y + zz.h / 2 - 8; } }
      else if (f) { cam.tx = f.x; cam.ty = f.y; }
      else {
        const list = camTargets(), fresh = list.find((c) => c.wait && !cam.seen.has(c.key));
        if (fresh) { cam.seen.add(fresh.key); cam.key = fresh.key; cam.until = now + Math.min(15000, hold); }   // somebody just started waiting
        else if (now > cam.until || !list.some((c) => c.key === cam.key)) {
          if (list.length) { cam.i = (cam.i + 1) % list.length; cam.key = list[cam.i].key; } else cam.key = null;
          cam.until = now + hold;
        }
        if (cam.key && cam.key !== cam.shown) {                              // a title when the camera moves to a new place
          cam.shown = cam.key;
          const pw = cam.key.startsWith('w:') ? people.get(cam.key.slice(2)) : null;
          if (pw) cam.banner = { t0: now, text: displayName(pw) + U.waitsBanner };   // rooms have their signs; only a wait gets a title
        }
        const cur = list.find((c) => c.key === cam.key);
        if (cur) { cam.tx = cur.x; cam.ty = cur.y; } else { cam.tx = scene.w / 2; cam.ty = scene.h / 2; }
        if (cam.seen.size > 200) cam.seen.clear();
      }
      const k = cam.init && !reduce ? 1 - Math.exp(-dt * 0.9) : 1;
      cam.x += (cam.tx - cam.x) * k; cam.y += (cam.ty - cam.y) * k; cam.init = true;
      scale = z;
      const sw = scene.w * z, sh = scene.h * z;
      offX = sw <= W ? Math.round((W - sw) / 2) : Math.round(Math.max(W - sw, Math.min(0, W / 2 - cam.x * z)));
      const area = dlgTop - hud;                                           // between the counters and the dialog row
      offY = sh <= area ? Math.round(hud + (area - sh) / 2) : Math.round(Math.max(dlgTop - sh, Math.min(hud * 0.35, (hud + dlgTop) / 2 - cam.y * z)));
    }

    let shadowCv = null;
    function softShadow(x, y, w) {                                           // a soft oval under a person
      if (!shadowCv) {
        shadowCv = document.createElement('canvas'); shadowCv.width = 32; shadowCv.height = 10;
        const g = shadowCv.getContext('2d'); g.translate(16, 5); g.scale(1, 0.3);
        const gr = g.createRadialGradient(0, 0, 0, 0, 0, 16); gr.addColorStop(0, 'rgba(40,20,8,.42)'); gr.addColorStop(1, 'rgba(40,20,8,0)');
        g.fillStyle = gr; g.fillRect(-16, -16, 32, 32);
      }
      ctx.drawImage(shadowCv, Math.round(x - w / 2), Math.round(y - 3), w, 6);
    }
    function bakeShadows(g) {                                               // soft shadows under furniture, painted once with the floor
      const oval = (cx, cy, rx, ry, a) => { g.save(); g.translate(cx, cy); g.scale(1, ry / rx); const gr = g.createRadialGradient(0, 0, 0, 0, 0, rx); gr.addColorStop(0, 'rgba(40,20,8,' + a + ')'); gr.addColorStop(1, 'rgba(40,20,8,0)'); g.fillStyle = gr; g.fillRect(-rx, -rx, 2 * rx, 2 * rx); g.restore(); };
      scene.objs.forEach((o) => { if (!o.wall && o.img !== 'A_COFFEE' && o.foot > 2 * T + 4) oval(o.x + o.w / 2, o.foot - 2, o.w / 2 + 4, 5, 0.34); });
      scene.desks.forEach((d) => { oval(d.x + 24, d.y + 37, 30, 7, 0.36); d.seats.forEach((s) => oval(s.x, s.y + (s.side ? 4 : -2), 10, 3, 0.25)); });
    }
    function floorGrain(g) {                                                // tile-to-tile variation, a few scuffs
      scene.floors.forEach((f) => {
        for (let y = f.y; y < f.y + f.h; y += T) for (let x = f.x - (f.x % T); x < f.x + f.w; x += T) {
          const r = rnd(x * 3 + 1, y * 5 + 2);
          if (r < 0.28) { g.fillStyle = 'rgba(40,20,8,.045)'; g.fillRect(x, y, T, T); }
          else if (r > 0.86) { g.fillStyle = 'rgba(255,240,210,.06)'; g.fillRect(x, y, T, T); }
          if (rnd(y, x) > 0.93) { g.fillStyle = 'rgba(40,20,8,.12)'; g.fillRect(x + 3 + Math.floor(rnd(x, 1) * 8), y + 4 + Math.floor(rnd(1, y) * 8), 3, 1); }
        }
      });
    }
    function drawBeams(L, h, t, owners) {                                   // sun through the windows with dust in it; lamps glow a little by day
      ctx.save(); ctx.globalCompositeOperation = 'screen';
      if (L.dark < 0.55) {
        const gold = h < 9 || h > 16.5, a = (gold ? 0.3 : 0.2) * (1 - L.dark * 1.5), sh = Math.round((13 - h) * 2.5);
        const col = gold ? '255,190,120' : '255,236,196';
        scene.windows.forEach((w, i) => {
          const gr = ctx.createLinearGradient(0, 24, 0, 96); gr.addColorStop(0, 'rgba(' + col + ',' + a.toFixed(3) + ')'); gr.addColorStop(1, 'rgba(' + col + ',0)');
          ctx.fillStyle = gr; ctx.beginPath(); ctx.moveTo(w.x + 3, 24); ctx.lineTo(w.x + 29, 24); ctx.lineTo(w.x + 37 + sh, 96); ctx.lineTo(w.x - 5 + sh, 96); ctx.closePath(); ctx.fill();
          if (reduce) return;
          for (let j = 0; j < 8; j++) {
            const v = (rnd(i, j) + t * 0.012 * (0.6 + rnd(j, i))) % 1, u = rnd(j * 3, i + 1);
            const x = w.x + 4 + u * 26 + (sh + 6 * (u - 0.5)) * v + Math.sin(t * 0.6 + j * 1.7) * 2, y = 28 + v * 62;
            ctx.fillStyle = 'rgba(255,248,225,' + Math.min(0.9, (1 - v) * a * 4).toFixed(2) + ')'; ctx.fillRect(Math.round(x), Math.round(y), 1, 1);
          }
        });
        const pool = (x, y, r, c, al) => { const g = ctx.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, 'rgba(' + c + ',' + al + ')'); g.addColorStop(1, 'rgba(' + c + ',0)'); ctx.fillStyle = g; ctx.fillRect(x - r, y - r, 2 * r, 2 * r); };
        scene.desks.forEach((d) => d.seats.forEach((s) => { const o = owners[s.zone + ':' + s.slot]; if (o) { const kit = kitOf(s, o); if (kit.lamp) pool(kit.lamp.x, kit.lamp.y + 8, 20, '255,214,150', 0.12); } }));
        if (scene.fire) pool(scene.fire.x, scene.fire.y + 18, 40, '255,160,80', (0.16 + 0.03 * Math.sin(t * 9)).toFixed(3));
      }
      ctx.restore();
    }
    function warmth(L, t, owners) {                                         // a warm grade and a soft bloom around every lamp
      ctx.save();
      const W = TH.warm || WARM0, col = (v, a, b) => (typeof v === 'function' ? v(a, b) : v);
      ctx.globalCompositeOperation = 'soft-light'; ctx.fillStyle = 'rgba(' + W.grade + ',' + (W.a0 + L.dark * W.a1).toFixed(3) + ')'; ctx.fillRect(0, 0, scene.w, scene.h);
      ctx.globalCompositeOperation = 'screen';
      const halo = (x, y, r, c, a) => { const g = ctx.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, 'rgba(' + c + ',' + a.toFixed(3) + ')'); g.addColorStop(1, 'rgba(' + c + ',0)'); ctx.fillStyle = g; ctx.fillRect(x - r, y - r, 2 * r, 2 * r); };
      const kb = (0.16 + L.dark * 0.34) * (W.k || 1);
      scene.desks.forEach((d) => d.seats.forEach((s) => { const o = owners[s.zone + ':' + s.slot]; if (o) { const kit = kitOf(s, o); if (kit.lamp) halo(kit.lamp.x, kit.lamp.y + 2, 13, col(W.lamp, s, o), kb); } }));
      if (scene.fire) halo(scene.fire.x, scene.fire.y + 10, 28, '255,170,80', kb + 0.06 * Math.sin(t * 11));
      if (scene.fish) halo(scene.fish.x, scene.fish.y, 14, '120,220,255', kb * 0.6);
      scene.lamps.forEach((l, i) => halo(l.x, l.kind === 'pendant' ? l.y + 3 : l.foot - 23, l.kind === 'pendant' ? 11 : 13, col(l.kind === 'pendant' ? W.pend : W.floor, l, i), kb));
      ctx.restore();
    }
    function banner(now) {                                                 // the place the camera arrives at, like a location title in a game
      const b = cam.banner;
      if (!b) return;
      const life = b.ms || (b.quick ? 1300 : 3200), age = now - b.t0;
      if (age > life || age < 0) return;
      const a = Math.min(1, age / 250, (life - age) / 400), k = uiK(), f = 8 * (k + (b.quick ? 0 : 1));
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = Math.max(0, a);
      const col = uiOn() ? (TH.ui ? TH.ui.gold : '#5a2e10') : '#fbe9c8', maxW = vw - 12 * k;
      let lines = [{ s: b.text, f, col }], box = labelBox(lines, 'frame', k);
      if (box.w > maxW && f > 8 * k) { lines = [{ s: b.text, f: 8 * k, col }]; box = labelBox(lines, 'frame', k); }   // a phone: one size smaller
      if (box.w > maxW) {                                                  // still too long (a phone, German): two lines, split where the longer one is shortest
        const w = b.text.split(' '), ff = lines[0].f;
        for (let i = 1; i < w.length; i++) {
          const two = [w.slice(0, i), w.slice(i)].map((x) => ({ s: x.join(' '), f: ff, col })), bx = labelBox(two, 'frame', k);
          if (bx.w < box.w) { lines = two; box = bx; }
        }
      }
      if (box.w > maxW) { lines = lines.map((l) => ({ s: fitText(l.s, maxW - 2 * box.pad.x, l.f), f: l.f, col })); box = labelBox(lines, 'frame', k); }
      drawBox(box, lines, (vw - box.w) / 2, hudH() + 4 * k - (1 - a) * 2 * k, 'frame', k, 'center');
      ctx.restore();
    }
    let vig = null;
    function vignette() {
      if (!vig || vig.width !== vw || vig.height !== vh) {
        vig = document.createElement('canvas'); vig.width = vw; vig.height = vh;
        const g = vig.getContext('2d'), gr = g.createRadialGradient(vw / 2, vh * 0.42, Math.min(vw, vh) * 0.38, vw / 2, vh * 0.42, Math.hypot(vw, vh) * 0.62);
        const vc = TH.vig || '24,12,6'; gr.addColorStop(0, 'rgba(' + vc + ',0)'); gr.addColorStop(1, 'rgba(' + vc + ',.12)'); g.fillStyle = gr; g.fillRect(0, 0, vw, vh);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(vig, 0, 0);
    }
    me.sendTo = function (id, pose) {                                        // mockups: send an idle person to a kind of spot
      const p = people.get(id);
      if (!p || !scene) return false;
      let idx = scene.coffee.findIndex((s) => s.pose === pose && !s.taken && s.pair && s.pair.taken);
      if (idx < 0) idx = scene.coffee.findIndex((s) => s.pose === pose && !s.taken);
      if (idx < 0) return false;
      release(p); scene.coffee[idx].taken = p.id; p.coffeeIdx = idx; p.coffee = scene.coffee[idx]; p.moveAt = 0; p.stay = true;
      return true;
    };

    // ----------------------------------------------------------- loop
    function frame(ts) {
      if (!running) return;
      raf = requestAnimationFrame(frame);
      let moving = !!TS.jump;                                                // a jump plays at 30 fps
      people.forEach((p) => { if (p.path.length) moving = true; });
      if (bots.some((b) => b.path.length)) moving = true;
      if (camOn() && scene && (Math.abs(cam.tx - cam.x) > 0.6 || Math.abs(cam.ty - cam.y) > 0.6 || (cam.z && Math.abs(zoomScale() - cam.z) > 0.005))) moving = true;   // the camera glides or zooms
      if (ts - last < (moving || spot.typing ? 30 : 80)) return;   // 30 fps while someone walks, a line types or the camera moves; 12 fps otherwise
      const dt = Math.min(0.1, (ts - last) / 1000 || 0); last = ts;
      const t0 = performance.now();
      themeTick();                                                           // time travel's next era, a jump's progress: on drawn frames only
      step(dt, ts);
      if (camOn() && scene) updateCam(dt, ts);
      draw(ts / 1000, ts);
      me.stats.frameMs = +((me.stats.frameMs || 0) * 0.9 + (performance.now() - t0) * 0.1).toFixed(2);
      if (me.stats.frameMs > 22 && pixelCap > CAP_LOW) { if (!slowSince) slowSince = ts; else if (ts - slowSince > 4000) { pixelCap = CAP_LOW; slowSince = 0; fullAt = ts + fullWait; fullWait = Math.min(3600000, fullWait * 3); me.resize(); } } else slowSince = 0;
      // a busy minute is not for ever: the full size comes back after 2 minutes, then 6, 18… when it proves slow again
      if (!lowAsked && pixelCap === CAP_LOW && ts > fullAt && me.stats.frameMs < 12) { pixelCap = CAP_FULL; me.resize(); }
      if ((window.devicePixelRatio || 1) !== seenDpr) me.resize();           // moved to another screen: the density changes without a resize event
      fpsN++; if (ts - fpsT > 1000) { me.stats.fps = Math.round(fpsN * 1000 / (ts - fpsT)); fpsN = 0; fpsT = ts; }
      me.stats.frames++;
    }

    me.setModel = setModel;
    const CAP_LOW = 2.3e6, CAP_FULL = 8.5e6, lowAsked = /[?&]q=low/.test(location.search);
    let pixelCap = lowAsked ? CAP_LOW : CAP_FULL, slowSince = 0, fullAt = 0, fullWait = 120000, seenDpr = 0;   // fullAt: when a slowed page tries the full size again
    me.resize = function () {
      const w = Math.max(200, canvas.clientWidth), h = Math.max(150, canvas.clientHeight);
      // as sharp as the screen, up to 4K; ?q=low or a slow browser gives about 1080p. Over the cap it is the screen's own density over a whole
      // number, so pixels stay square and the UI and the rooms keep their size (1.1 on a 1920x976 window at density 2 shrank them by a tenth);
      // under it the density itself, below 1 too: a browser zoomed out to 90 % drew at 0.5, blurred over 1.8 screen pixels
      const own = seenDpr = window.devicePixelRatio || 1, room = Math.sqrt(pixelCap / (w * h));
      dpr = Math.min(3, own / Math.max(1, Math.ceil(own / room - 0.02)));
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      vw = canvas.width; vh = canvas.height;
      uiSize();
      me.stats.canvas = vw + 'x' + vh;
      if (people.size || (model.servers || []).length) { buildScene(); people.forEach((p) => { if (p.seat && !p.leaving && p.mode !== 'walk') place(p); }); } else scene = null;
    };
    me.start = function () { if (running) return; running = true; last = performance.now(); raf = requestAnimationFrame(frame); };
    me.stop = function () { running = false; cancelAnimationFrame(raf); };
    // a pointer over a person shows their whole line in the dialog box (the map in a browser; a TV has no pointer)
    canvas.addEventListener('mousemove', (e) => {
      if (!scene) return;
      const r = canvas.getBoundingClientRect(), S = scale * dpr;
      const x = ((e.clientX - r.left) * dpr - offX * dpr) / S, y = ((e.clientY - r.top) * dpr - offY * dpr) / S;
      let hit = null;
      people.forEach((p) => { if (Math.abs(p.x - x) < 9 && y > p.y - 30 && y < p.y + 3 && p.name && p.now) hit = p.id; });
      if (hit !== hoverId) { hoverId = hit; hoverT0 = performance.now(); }
    });
    canvas.addEventListener('mouseleave', () => { hoverId = null; });
    me.people = people;
    me.events = () => events;                                               // tests: the feed, newest first
    me.spot = spot;
    me.peek = () => ({ scale, offX, offY, dpr, scene, vw, vh });
    me.bots = bots;
    me.skinOf = (k) => skinOf[k];
    me.textOf = (id, label, now) => { const p = people.get(id); return p ? textOf(p, label, phraseOf(p, label), now) : ''; };   // tests
    me.phrase = (id, label) => { const p = people.get(id); return p ? spokenOf(p, phraseOf(p, label), phraseKey(p, label)) : ''; };   // tests
    me.cast = () => castImg;
    me.faces = () => faceImg;
    me.screenColours = (o, on, t) => {                                       // tests: the colours a desk monitor shows for a session
      const c = document.createElement('canvas'); c.width = 16; c.height = 16; const keep = ctx; ctx = c.getContext('2d', { willReadFrequently: true });
      try { themeSync(); if (TH.monitor) crt(0, 15, 1, o, on, t, 0); else screen(0, 15, o, on, t, 0); const d = ctx.getImageData(2, 3, 12, 7).data, set = new Set(); for (let i = 0; i < d.length; i += 4) set.add(((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]).toString(16).padStart(6, '0')); return [...set].sort(); }
      finally { ctx = keep; }
    };                                                   // tests and contact sheets: the cast canvas
    me.lookPrint = (id) => { const p = people.get(id); if (!p || !castCtx) return null; const d = castCtx.getImageData(0, p.look * 96, 400, 96).data; let h = 2166136261; for (let i = 0; i < d.length; i++) { h ^= d[i]; h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); };   // tests: one number per look
    me.lookColours = (id, x, y, w, hh) => { const p = people.get(id); const d = castCtx.getImageData(x, p.look * 96 + y, w, hh).data, c = new Set(); for (let i = 0; i < d.length; i += 4) if (d[i + 3]) c.add(((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]).toString(16).padStart(6, '0')); return [...c].sort(); };
    me.doneOf = (id) => { const p = people.get(id); return !!(p && doneShown(p)); };
    me.calendar = () => { const C = cal(); return { season: C.season, hol: C.hol.slice(), snow: C.snow, fall: C.fall, dayK: C.dayK, reg: C.reg.slice(), han: C.han, lit: (dark) => hanukkahLit(C, { dark }), sky: (h) => skyHour(h) }; };   // tests
    me.xmas = () => ({ on: xmas(), tree: scene && scene.xtree ? { x: scene.xtree.x, foot: scene.xtree.foot, w: scene.xtree.w } : null, windows: scene ? scene.windows.length : 0 });   // tests
    me.advance = (sec) => { for (let i = 0, n = Math.round(sec * 20); i < n; i++) step(0.05, performance.now()); };   // tests: run the people ahead
    me.frameAt = (t) => { if (!scene) return false; draw(t, t * 1000); return true; };   // tests: one frame at a given time, errors come out
    me.resize();
  }

  window.OfficeView = {
    ready: loadAll(),
    hour: null,              // set a number (0-24) to fix the time of day, for mockups and tests
    xmas: null,              // true or false forces the Christmas look; null: 1 December to 7 January
    date: null,              // 'YYYY-MM-DD': the office's date for its season and holidays (mockups and tests); null: today
    season: null,            // 'winter', 'spring', 'summer' or 'autumn' forces the season; null: by the date
    setLang, lang: () => LANG, hud: () => HUD, plural, onLang: (f) => langHooks.push(f),
    focus: null,             // {x, y} in art pixels or a room key: hold the camera there (mockups); camera: false shows the whole building
    tourMs: null,            // how long the camera stays at one place (default 20 s)
    LIVE, ZONE_TITLES,
    themes: THEME_KEYS.slice(), eras: ERAS.slice(),
    theme: () => TS.mode, themeNow: () => TS.id, era: eraNow, travel: () => TS.auto, themeJump: () => (TS.jump ? Object.assign({}, TS.jump) : null),
    setTheme: (id, keep) => { if (!themeId(id)) return false; setThemeMode(id, { by: keep ? 'key' : 'url', jump: false }); return true; },
    setTravel: (on, keep) => { setTravel(!!on, { by: keep ? 'key' : 'url', jump: false }); return TS.auto; },
    themeTick, themeClock: null,   // tests: a clock for the time travel and the jump
    create: (canvas, opts) => new Office(canvas, opts),
  };
})();
