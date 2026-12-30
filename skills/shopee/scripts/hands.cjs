/* Настоящие руки для браузера в контейнере market-browser.
 *
 * Мышь и клавиатура идут через Wayland-протоколы виртуального указателя и клавиатуры
 * (wlrctl, wtype): курсор на рабочем столе контейнера реально едет, это видно в окне
 * http://localhost:3011. Страница читается одним Runtime.evaluate по сырому CDP к одной
 * вкладке — без Playwright, без навигации по адресу, без подставленных событий и без
 * перехвата сети.
 *
 * Зачем. Замерено 30.11.2026 на одной и той же сессии Shopee:
 *   — клик, подставленный через CDP (page.mouse / Input.dispatchMouseEvent), по ссылке
 *     товара в корзине: pdp/get_pc ответил 90309999, через 1 с /verify/traffic/error;
 *   — те же ссылки настоящим указателем: три карточки, удаление 8 позиций и 8 добавлений
 *     в корзину без единой проверки.
 * Тест «isTrusted=true на пустой странице» этого различия не показывает — не верить ему.
 *
 * Что НЕ работает в этом контейнере (проверено, не пробовать заново):
 *   — ydotool: события уходят в ядро, вложенный композитор labwc их не видит вообще;
 *   — xdotool: окон Wayland не видит (0 окон);
 *   — wtype целой строкой и wlrctl keyboard: теряют буквы. Точно набирает только wtype
 *     по одной букве (включая вьетнамскую диакритику); дефис он не набирает.
 *
 * Правило: по Shopee ходим ТОЛЬКО через его интерфейс (поле поиска, карточки, значок
 * корзины, кнопки). Адрес в адресную строку не вводим и location не меняем. */
'use strict';
const { execFileSync } = require('child_process');

const NAME = process.env.SHOPEE_CONTAINER || 'market-browser';
const CDPH = `http://127.0.0.1:${Number(process.env.SHOPEE_CDP_PORT || 9360)}`;
const ENV = 'export XDG_RUNTIME_DIR=/config/.XDG WAYLAND_DISPLAY=wayland-0';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const sh = (c, timeout = 60000) => execFileSync('docker', ['exec', NAME, 'sh', '-c', `${ENV}; ${c}`],
  { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });

let pos = null;        // где сейчас курсор, экранные пиксели
let toolsOk = false;

/** wlrctl и grim в образ не входят: после пересоздания контейнера доставляем их сами. */
function ensureTools() {
  if (toolsOk) return;
  const miss = sh('for t in wlrctl wtype grim; do command -v $t >/dev/null || echo $t; done').trim();
  if (miss) {
    const pk = miss.split(/\s+/).join(' ');
    sh(`apt-get install -y --no-install-recommends ${pk} >/tmp/hands_apt.log 2>&1 || (apt-get update >/dev/null 2>&1 && apt-get install -y --no-install-recommends ${pk} >/tmp/hands_apt.log 2>&1)`, 240000);
  }
  toolsOk = true;
}

const tabs = async () => (await (await fetch(`${CDPH}/json/list`)).json()).filter((t) => t.type === 'page');

/** Чтение одной вкладки. Релей CDP контейнера рвёт соединение после ~10 с тишины,
 *  поэтому сокет при необходимости открывается заново перед каждым чтением. */
async function attach(tab) {
  const url = tab.webSocketDebuggerUrl.replace(/ws:\/\/[^/]+/, CDPH.replace('http', 'ws'));
  let ws = null; let id = 0; const pend = new Map();
  const open = async () => {
    ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP: сокет вкладки не открылся')); });
    ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && pend.has(j.id)) { pend.get(j.id)(j); pend.delete(j.id); } };
  };
  await open();
  const once = (expression) => new Promise((res, rej) => {
    const i = ++id;
    const to = setTimeout(() => { pend.delete(i); rej(new Error('evaluate timeout')); }, 8000);
    pend.set(i, (j) => {
      clearTimeout(to);
      if (j.error || j.result?.exceptionDetails) rej(new Error(String(j.error?.message || j.result.exceptionDetails.exception?.description || j.result.exceptionDetails.text).slice(0, 160)));
      else res(j.result.result.value);
    });
    ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  });
  /** Только чтение, поэтому повтор безопасен: страница бывает занята, пока грузится. */
  const ev = async (expression) => {
    for (let a = 0; ; a++) {
      try { if (!ws || ws.readyState !== 1) await open(); return await once(expression); }
      catch (e) { if (a >= 2 || !/timeout|сокет|context|navigat/i.test(e.message)) throw e; await sleep(1200); }
    }
  };
  /** Вызвать самодостаточную функцию страницы с аргументами. */
  const call = (fn, ...args) => ev(`(${src(fn)})(${args.map((a) => JSON.stringify(a)).join(',')})`);
  return { ev, call, close: () => { try { ws.close(); } catch { /* уже закрыт */ } }, tab };
}

/** Исходник функции страницы. Метод объекта (`name(a) {…}`) сам по себе не выражение — дописываем `function`. */
const src = (fn) => { const s = String(fn); return /^(async\s+)?function\b|^\(|^[A-Za-z_$][\w$]*\s*=>/.test(s) ? s : `function ${s}`; };
/** Элемент для clickEl: самодостаточная функция страницы + аргументы → «() => Element». */
const el = (fn, ...args) => `() => (${src(fn)})(${args.map((a) => JSON.stringify(a)).join(',')})`;

/** Геометрия окна. Пересчёт «страница → экран» считает только окно без рамки:
 *  cy — высота хрома (outerHeight - innerHeight), плюс смещение окна по вертикали
 *  (screenY). 29.12.2026: после разблокировки владельцем окно встало на y=90
 *  (панель labwc сверху, 90 px) — раньше geo просто падала с «не во весь экран»,
 *  и add не работал. Теперь sy входит в cy, а по горизонтали окно по-прежнему
 *  должно начинаться от левого края (sx=0), масштаб 1. */
async function geo(pg) {
  const g = await pg.ev('({ iw: innerWidth, ih: innerHeight, cy: outerHeight - innerHeight, sx: screenX, sy: screenY, dpr: devicePixelRatio })');
  if (g.sx !== 0 || g.dpr !== 1) throw new Error(`окно браузера не от левого края или масштаб не 1 (${JSON.stringify(g)}) — координаты не выверены`);
  g.cy += g.sy;                                  // окно может стоять ниже верхнего края экрана
  g.winSy = g.sy;
  return g;
}

function pin() { ensureTools(); sh('wlrctl pointer move -5000 -5000'); pos = { x: 0, y: 0 }; }

/** Провести курсор в экранную точку. По умолчанию слегка изогнутой дугой; у края экрана и
 *  при straight — по прямой (шаги, упёршиеся в край, теряются, и счёт позиции съезжает). */
function moveTo(x, y, { straight = false } = {}) {
  if (!pos) pin();
  x = Math.round(x); y = Math.round(y);
  const dx = x - pos.x; const dy = y - pos.y; const dist = Math.hypot(dx, dy);
  if (dist < 1) return;
  const near = (v, max) => v < 90 || v > max - 90;
  const edge = near(x, 1920) || near(y, 1080) || near(pos.x, 1920) || near(pos.y, 1080);
  const n = Math.max(6, Math.min(34, Math.round(dist / 28)));
  const bend = (edge || straight) ? 0 : rnd(-0.12, 0.12) * dist;
  const nx = -dy / dist; const ny = dx / dist;
  const cmds = []; let px = 0; let py = 0;
  for (let i = 1; i <= n; i++) {
    const t = i / n; const e = t * t * (3 - 2 * t); const arc = Math.sin(Math.PI * t) * bend;
    const tx = Math.round(dx * e + nx * arc); const ty = Math.round(dy * e + ny * arc);
    if (tx !== px || ty !== py) cmds.push(`wlrctl pointer move ${tx - px} ${ty - py}`, `sleep 0.0${Math.round(rnd(1, 3))}`);
    px = tx; py = ty;
  }
  if (px !== dx || py !== dy) cmds.push(`wlrctl pointer move ${dx - px} ${dy - py}`);
  sh(cmds.join('; '));
  pos = { x, y };
}
const press = (btn = 'left') => sh(`wlrctl pointer click ${btn}`);
/** Колесо: notches > 0 — вниз. Один щелчок ≈ 120 px. */
function wheel(notches) {
  const s = notches > 0 ? 10 : -10; const c = [];
  for (let i = 0; i < Math.abs(notches); i++) c.push(`wlrctl pointer scroll ${s} 0`, `sleep 0.${Math.round(rnd(12, 30))}`);
  if (c.length) sh(c.join('; '));
}

/** Что клавиатура набирает точно (проверено 30.11.2026 по одной букве через wtype): латиница,
 *  цифры, пробел, точка, запятая, слэш, вьетнамские буквы с диакритикой, заглавные. Дефис не
 *  набирается вовсе, кавычки ломают вызов — их меняем на пробел. */
const typable = (t) => String(t).normalize('NFC').replace(/[-'"`\\\u2010-\u2015]/g, ' ').replace(/\s+/g, ' ').trim();
/** Без диакритики и в нижнем регистре — для сравнения названий, не для набора. */
const fold = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
/** Набор по одной букве с паузами (целой строкой wtype теряет буквы). Возвращает набранный текст. */
async function typeText(text) {
  const t = typable(text);
  for (const ch of t) { sh(`wtype '${ch}'`); await sleep(rnd(70, 190)); }
  return t;
}
const key = (k) => sh(`wtype -k ${k}`);                      // Return, BackSpace, Escape, Tab
const combo = (mod, ch) => sh(`wtype -M ${mod} ${ch} -m ${mod}`);   // combo('ctrl', 'a')
const comboKey = (mod, k) => sh(`wtype -M ${mod} -k ${k} -m ${mod}`); // comboKey('ctrl', 'Tab')

/** Снимок рабочего стола контейнера вместе с курсором — то, что видит владелец. */
function shot(file) {
  ensureTools();
  sh('grim -c /tmp/hands_shot.png');
  execFileSync('docker', ['cp', `${NAME}:/tmp/hands_shot.png`, file], { stdio: 'pipe' });
  return file;
}

/** Найти элемент, докрутить колесом в экран (включая вложенные списки с собственной
 *  прокруткой), подвести курсор, убедиться по :hover, что курсор действительно над ним,
 *  и только тогда нажать. Нажатие одно, без повторов.
 *  top/bottom — сколько пикселей сверху/снизу закрыто липкими панелями;
 *  at — доля ширины/высоты элемента, куда целиться (по умолчанию середина ±15%). */
async function clickEl(pg, elJs, { btn = 'left', label = '', dry = false, top = 130, bottom = 70, at = null } = {}) {
  const g = await geo(pg);
  const info = `(() => { const e = (${elJs})(); if (!e) return null; const r = e.getBoundingClientRect();
    let c = e.parentElement; while (c && c !== document.body && c !== document.documentElement) { const s = getComputedStyle(c); if (/(auto|scroll)/.test(s.overflowY) && c.scrollHeight > c.clientHeight + 4) break; c = c.parentElement; }
    const cr = (c && c !== document.body && c !== document.documentElement) ? c.getBoundingClientRect() : null;
    return { x: r.left, y: r.top, w: r.width, h: r.height, ct: cr ? cr.top : null, cb: cr ? cr.bottom : null, ccx: cr ? (cr.left + cr.right) / 2 : null,
      txt: (e.innerText || e.value || '').replace(/\\s+/g, ' ').trim().slice(0, 60), hov: e.matches(e.localName + ':hover') }; })()`;   // с именем тега: в quirks-режиме голый :hover совпадает только со ссылками
  let r = null;
  for (let i = 0; ; i++) {
    r = await pg.ev(info);
    if (!r) throw new Error(`нет элемента на странице: ${label}`);
    if (r.w < 2 || r.h < 2) throw new Error(`элемент не отрисован: ${label}`);
    if (i >= 18) throw new Error(`не докрутил до элемента: ${label}`);
    if (r.ct !== null && r.cb <= g.ih && (r.y < r.ct + 2 || r.y + r.h > r.cb - 2)) {       // скрыт в своём списке: крутим сам список
      moveTo(r.ccx + rnd(-50, 50), (r.ct + r.cb) / 2 + g.cy + rnd(-15, 15)); await sleep(250);
      wheel(r.y + r.h > r.cb - 2 ? 1 : -1); await sleep(rnd(450, 700));
      continue;
    }
    if (r.y >= top && r.y + r.h <= g.ih - bottom) break;
    if (!pos || pos.y < g.cy + 150 || pos.y > g.cy + g.ih - 150) moveTo(g.iw / 2 + rnd(-250, 250), g.cy + rnd(400, 560));
    const need = r.y < top ? r.y - 300 : r.y + r.h - (g.ih - 260);
    wheel(Math.max(-6, Math.min(6, Math.round(need / 120) || (need > 0 ? 1 : -1))));
    await sleep(rnd(600, 1000));
  }
  const fx = at ? at[0] : rnd(0.35, 0.65); const fy = at ? at[1] : rnd(0.35, 0.65);
  const X = r.x + r.w * fx; const Y = r.y + r.h * fy + g.cy;
  const hovered = async () => { await sleep(rnd(250, 450)); return (await pg.ev(info))?.hov === true; };
  moveTo(X, Y);
  let ok = await hovered();
  if (!ok) {
    /* Не над элементом: либо по дороге курсор задел строку с выпадающим окном, и оно закрыло
       цель (так «Shopping Guarantee» закрывал варианты), либо съехал счёт позиции. Отходим
       на правое поле страницы от угла экрана и подходим по строке самой цели, по прямой. */
    const mx = Math.min(g.iw - 230, g.iw / 2 + 690);
    pin(); moveTo(mx, 60, { straight: true }); moveTo(mx, Y, { straight: true }); await sleep(900);
    r = await pg.ev(info); if (!r) throw new Error(`элемент пропал: ${label}`);
    moveTo(r.x + r.w * fx, r.y + r.h * fy + g.cy, { straight: true });
    ok = await hovered();
  }
  if (!ok) throw new Error(`курсор не над элементом (${label}) — не нажимаю`);
  if (!dry) press(btn);
  return r;
}

/** Вкладка, которая сейчас на экране. */
async function visible() {
  for (const t of await tabs()) {
    let pg = null;
    try { pg = await attach(t); if ((await pg.ev('document.visibilityState')) === 'visible') return { tab: t, pg }; pg.close(); }
    catch { if (pg) pg.close(); }
  }
  return null;
}
/** Перевести подходящую вкладку на передний план и вернуть её.
 *  29.12.2026: Ctrl+Tab по кругу не работает, когда на экране чужая вкладка (meInvoice),
 *  а нужная — shopee: wlrctl-овский Ctrl+Tab в контейнере не переключает вкладки, и
 *  switchTo возвращал null («нет вкладки shopee.vn»). Поэтому сначала пробуем штатный
 *  Chrome-механизм активации вкладки через CDP HTTP /json/activate/<id> — это НЕ навигация
 *  и не переход по адресу, просто фокус на уже открытую вкладку. Ctrl+Tab остаётся запасным. */
async function switchTo(pred) {
  const all = await tabs();
  const match = all.find((t) => { try { return pred(t); } catch { return false; } });
  if (match) {
    const v0 = await visible();
    if (v0 && pred(v0.tab)) return v0;
    try { await fetch(`${CDPH}/json/activate/${match.id}`); } catch { /* ниже — Ctrl+Tab */ }
    await sleep(rnd(700, 1100));
    const v = await visible();
    if (v && pred(v.tab)) return v;
  }
  const n = all.length;
  for (let i = 0; i <= n; i++) {
    const v = await visible();
    if (v && pred(v.tab)) return v;
    if (v) v.pg.close();
    if (i === n) break;
    comboKey('ctrl', 'Tab'); await sleep(rnd(700, 1100));
  }
  return null;
}

module.exports = { NAME, sh, sleep, rnd, ensureTools, tabs, attach, el, src, geo, pin, moveTo, press, wheel, fold, typable, typeText, key, combo, comboKey, shot, clickEl, visible, switchTo };
