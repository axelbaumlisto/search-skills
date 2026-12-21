/* Корзина Shopee настоящими нажатиями (см. hands.cjs — там же, зачем это и что не работает).
 *
 * Весь путь идёт через интерфейс Shopee: значок корзины, «Select All» → «Delete» → «YES»,
 * поле поиска → карточка в выдаче → кнопка варианта → «Add To Cart». Ни одного перехода
 * по адресу. Каждое нажатие делается один раз и только после сверки, что курсор над целью;
 * результат читается со страницы, а не выводится из факта нажатия.
 *
 * Проверено 30.11.2026 на shopee.vn, интерфейс English. Вьетнамские подписи кнопок в
 * выражениях ниже добавлены по аналогии и на живой странице НЕ проверялись. */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('./hands.cjs');
const { R } = require('./regions.cjs');
const { sleep, rnd } = H;

const ROWS_JS = fs.readFileSync(path.join(__dirname, 'js', 'rows.js'), 'utf8')
  .split('__CART_ROWS__').join(fs.readFileSync(path.join(__dirname, 'js', '_cart_rows.js'), 'utf8'));

/* ---------- функции, которые исполняются на странице (только чтение) ---------- */
const P = {
  state(emptyRe) {
    const t = document.body ? document.body.innerText : '';
    const b = document.querySelector('.shopee-cart-number-badge');
    const all = document.querySelector('input[aria-label="Click here to select all products"]');
    return {
      path: decodeURIComponent(location.pathname), verify: /\/verify\//.test(location.pathname),
      onPurchase: /^\/user\/purchase/.test(decodeURIComponent(location.pathname)),
      h1: ((document.querySelector('h1') || {}).innerText || '').trim(),
      badge: b ? Number(b.innerText.trim()) : null,
      empty: new RegExp(emptyRe, 'i').test(t),
      selectAll: Number((t.match(/Select All \((\d+)\)|Chọn Tất Cả \((\d+)\)/) || []).slice(1).find(Boolean) || 0) || null,
      allChecked: all ? all.getAttribute('aria-checked') === 'true' : null,
      totalItems: Number((t.match(/Total \((\d+) items?\)|Tổng (?:thanh toán|cộng) \((\d+) [Ss]ản phẩm\)/) || []).slice(1).find(Boolean) || 0),
    };
  },
  verifyInfo() {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 30 && r.height > 15 && r.top >= 0 && r.top < innerHeight; };
    return { verify: /\/verify\//.test(location.pathname), path: location.pathname, text: (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').trim().slice(0, 300),
      buttons: [...document.querySelectorAll('button, [role="button"]')].filter(vis).map((e) => (e.innerText || '').trim()).filter(Boolean) };
  },
  verifyConfirm(re) {
    return [...document.querySelectorAll('button, [role="button"]')].find((e) => { const r = e.getBoundingClientRect(); return r.width > 30 && r.height > 15 && r.top >= 0 && r.top < innerHeight && new RegExp(re, 'i').test((e.innerText || '').trim()); }) || null;
  },
  cartIcon() {
    // положение считаем от начала документа: шапка уезжает при прокрутке, clickEl сам докрутит до неё колесом
    return [...document.querySelectorAll('a[href="/cart"], a#cart_drawer_target_id')].find((e) => { const r = e.getBoundingClientRect(); const d = r.top + scrollY; return r.width > 8 && ((r.top >= 0 && r.top < 200) || (d >= 0 && d < 200)); }) || null;   // шапка бывает липкой (на экране) и обычной (в начале документа)
  },
  searchInput() {
    return [...document.querySelectorAll('input')].find((e) => { const r = e.getBoundingClientRect(); const d = r.top + scrollY; return r.width > 250 && r.height > 15 && ((r.top >= 0 && r.top < 230) || (d >= 0 && d < 230)) && (!e.type || e.type === 'text' || e.type === 'search'); }) || null;
  },
  /** Логотип Shopee в шапке (ссылка на главную). Единственный способ уйти с /mall/search
   *  не вводя адрес: поле поиска там подписано «Search in Shopee Mall» и держит mall-контекст. */
  logo() {
    return [...document.querySelectorAll('a[href="/"]')].find((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 15 && r.height > 8 && r.top >= 0 && r.top < 200;
    }) || null;
  },
  /** Блок аккаунта в шапке. Наведение раскрывает меню с «My Purchase» и прочим —
   *  это единственный способ дойти до заказов, не вводя адрес (go() на Shopee запрещён).
   *  Проверено 14.12.2026: клик по нему открывает /user/purchase/. */
  accountBlock() {
    const cands = [...document.querySelectorAll('*')].filter((n) => /navbar__link--account__container/.test(String(n.className)));
    for (const c of cands) { const r = c.getBoundingClientRect(); if (r.width > 20 && r.top >= 0 && r.top < 200) return c; }
    return null;
  },
  /** Ссылка в раскрытом меню/навигации по её адресу. */
  navLink(re) {
    const rx = new RegExp(re, 'i');
    return [...document.querySelectorAll('a[href]')].find((a) => {
      const r = a.getBoundingClientRect();
      return r.width > 20 && r.height > 8 && r.top >= 0 && r.top < innerHeight && rx.test(a.getAttribute('href'));
    }) || null;
  },
  /** Выбранная вкладка статуса заказов и число заказов в списке. */
  ordersState() {
    const t = document.body ? document.body.innerText : '';
    return {
      path: decodeURIComponent(location.pathname), verify: /\/verify\//.test(location.pathname),
      onPurchase: /^\/user\/purchase/.test(decodeURIComponent(location.pathname)),
      orders: [...document.querySelectorAll('a[href*="/user/purchase/order/"]')]
        .map((a) => (a.getAttribute('href').match(/order\/(\d+)/) || [])[1]).filter(Boolean),
      painted: /Order (?:ID|Total|Total Payment)|Mã đơn hàng|Tổng tiền/i.test(t) || t.length > 400,
    };
  },
  /** Видимая кнопка по тексту. zone: 'footer' — нижние 130 px экрана, 'any' — где угодно на экране. */
  button(re, zone) {
    const rx = new RegExp(re, 'i');
    return [...document.querySelectorAll('button')].find((e) => {
      const r = e.getBoundingClientRect();
      if (r.width < 12 || r.height < 8 || r.bottom < 0 || r.top > innerHeight) return false;
      if (zone === 'footer' && r.top < innerHeight - 130) return false;
      return rx.test((e.innerText || '').replace(/\s+/g, ' ').trim());
    }) || null;
  },
  /** «Delete» нижней панели — тот, что стоит рядом с «Select All». Искать его просто по тексту в
   *  нижней части экрана нельзя: туда же попадает «Delete» строки товара, заехавшей под липкую
   *  панель, и он в документе идёт раньше (30.11.2026 курсор из-за этого встал не туда; нажатия
   *  не было — сверка по :hover не пропустила). */
  footerDelete(selRe, delRe) {
    const norm = (e) => (e.innerText || '').replace(/\s+/g, ' ').trim();
    const sa = [...document.querySelectorAll('button')].find((e) => new RegExp(selRe, 'i').test(norm(e)) && e.getBoundingClientRect().width > 12);
    for (let n = sa && sa.parentElement, i = 0; n && i < 4; n = n.parentElement, i++) {
      const d = [...n.querySelectorAll('button')].find((e) => new RegExp(delRe, 'i').test(norm(e)));
      if (d) return d;
    }
    return null;
  },
  dialog(re) {
    const rx = new RegExp(re, 'i');
    const b = [...document.querySelectorAll('button')].find((e) => rx.test((e.innerText || '').trim()) && e.getBoundingClientRect().width > 20);
    for (let n = b, i = 0; n && i < 7; n = n.parentElement, i++) {
      const t = (n.innerText || '').replace(/\s+/g, ' ').trim();
      if (t.length > 25 && t.length < 300 && n.querySelectorAll('button').length >= 2) return t;
    }
    return null;
  },
  /** Карточка товара в выдаче — по ссылке именно на товар, не «Find Similar» (у той в адресе
   *  тоже есть itemid). У самой ссылки размер нулевой (display: contents), поэтому возвращаем
   *  ближайшего предка с размером: 30.11.2026 фильтр «ссылка крупнее 80 px» не видел товар,
   *  который в выдаче был. */
  cardLink(shopid, itemid) {
    const rx = new RegExp(`-i\\.${shopid}\\.${itemid}(\\?|$)|/product/${shopid}/${itemid}(\\?|$)`);
    const a = [...document.querySelectorAll('a[href]')].find((x) => rx.test(x.getAttribute('href')));
    for (let n = a, i = 0; n && i < 6; n = n.parentElement, i++) { const r = n.getBoundingClientRect(); if (r.width > 80 && r.height > 80) return n; }
    return null;
  },
  nextPage() {
    const b = document.querySelector('.shopee-page-controller .shopee-icon-button--right, .shopee-icon-button--right');
    return b && !b.disabled && b.getBoundingClientRect().width > 8 ? b : null;
  },
  pageNo() { return Number(new URLSearchParams(location.search).get('page') || 0); },
  cards() { return document.querySelectorAll('[data-sqe="item"], .shopee-search-item-result__item').length; },
  /** Карточка товара целиком — то же, что читает pdp_read.js для живого моста, но без навигации. */
  pdpRead() {
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const T = document.body ? document.body.innerText : '';
    const title = clean((document.querySelector('h1') || {}).innerText) || document.title.replace(/\s*\|\s*Shopee.*$/i, '').trim();
    const tiers = [];
    const seen = new Set();
    document.querySelectorAll('section').forEach((sec) => {
      if (sec.querySelector('section')) return;
      const opts = [...sec.querySelectorAll('button')].filter((b) => /selection-box/.test(String(b.className)));
      if (!opts.length) return;
      const options = opts.map((b) => ({
        name: clean(b.getAttribute('aria-label') || b.innerText),
        sold_out: b.getAttribute('aria-disabled') === 'true' || /disabled/.test(String(b.className)),
      }));
      const key = options.map((o) => o.name).join('|');
      if (seen.has(key)) return; seen.add(key);
      tiers.push({ name: clean((sec.innerText || '').split('\n')[0]), options });
    });
    const head = (T.split(/\bRatings\b/)[1] || T).split(/\bShipping\b/)[0] || '';
    const pick = (re, s) => { const m = (s || T).match(re); return m ? m[1] : null; };
    return JSON.stringify({
      name: title,
      price: pick(/([₫฿]\s?[\d.,]+(?:\s*-\s*[₫฿]?\s?[\d.,]+)?|[\d.,]+\s?[₫฿])/, head),
      price_block: clean(head).slice(0, 300),
      rating: pick(/\n(\d\.\d)\n[\d.,]+k?\+?\nRatings/),
      sold: pick(/([\d.,]+k?\+?)\s*Sold\b/i),
      stock: pick(/([\d,]+)\s*pieces? available/i),
      variations: tiers,
    });
  },
  /** Раздел отзывов текстом — страница уже открыта, ничего не навигируем.
   *  Режем на маркере конца отзывов: иначе в текст попадает весь низ страницы
   *  (вкладки, рекомендации, футер) — 14.12.2026 вернулось 40+ лишних строк товаров. */
  reviewsRead() {
    const T = document.body ? document.body.innerText : '';
    const i = T.search(/Product Ratings|Đánh Giá Sản Phẩm|Đánh giá sản phẩm/i);
    if (i < 0) return JSON.stringify({ found: false });
    let body = T.slice(i, i + 12000);
    const end = body.search(/\nShop Vouchers\b|\nRelated Products\b|\nOther Products You Might Like\b|\nCUSTOMER SERVICE\b/);
    if (end > 0) body = body.slice(0, end);
    return JSON.stringify({ found: true, text: body.trim() });
  },
  variantBtn(label) {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    return [...document.querySelectorAll('button')].find((e) => /selection-box/.test(String(e.className)) && norm(e.innerText) === norm(label)) || null;
  },
  pdp(addRe, toastRe) {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const vs = [...document.querySelectorAll('button')].filter((e) => /selection-box/.test(String(e.className)));
    const add = [...document.querySelectorAll('button')].find((e) => new RegExp(addRe, 'i').test(norm(e.innerText)) && e.getBoundingClientRect().width > 40);
    const q = [...document.querySelectorAll('input')].find((i) => /^\d+$/.test(i.value) && i.getBoundingClientRect().width > 20 && i.getBoundingClientRect().width < 90);
    const b = document.querySelector('.shopee-cart-number-badge');
    return {
      path: decodeURIComponent(location.pathname), verify: /\/verify\//.test(location.pathname),
      h1: norm((document.querySelector('h1') || {}).innerText), hasAdd: !!add, addDisabled: !!add && (add.disabled || add.getAttribute('aria-disabled') === 'true'),
      qty: q ? Number(q.value) : null, badge: b ? Number(b.innerText.trim()) : null,
      toast: new RegExp(toastRe, 'i').test(document.body.innerText),
      variants: vs.map((e) => ({ label: norm(e.innerText), selected: /selection-box-selected/.test(e.className), disabled: e.disabled || e.getAttribute('aria-disabled') === 'true' })),
    };
  },
  stepper(aria) {
    return [...document.querySelectorAll(`button[aria-label="${aria}"]`)].find((e) => { const r = e.getBoundingClientRect(); return r.width > 8 && r.top > 0 && r.top < innerHeight; }) || null;
  },
};

const CART_ROWS_SRC = fs.readFileSync(path.join(__dirname, 'js', '_cart_rows.js'), 'utf8');
/** Элемент внутри строки корзины с номером i (нумерация та же, что в выводе cart). */
const rowEl = (i, pick) => `() => { ${CART_ROWS_SRC}\n const r = cartRows()[${Number(i)}]; return r ? (${pick})(r) : null; }`;
const PICK = {
  inc: `(r) => r.querySelector('button[aria-label="Increase"]')`,
  dec: `(r) => r.querySelector('button[aria-label="Decrease"]')`,
  // «Delete» может лежать на уровень-два выше блока с ценой; выше строки не поднимаемся —
  // признак строки: внутри ровно один счётчик количества
  del: `(r) => { for (let n = r, k = 0; n && k < 4; n = n.parentElement, k++) { if (n.querySelectorAll('button[aria-label="Increase"]').length !== 1) break; const b = [...n.querySelectorAll('button')].find((x) => /^(Delete|Xóa)$/i.test((x.innerText || '').trim())); if (b) return b; } return null; }`,
  name: `(r) => { for (let n = r, k = 0; n && k < 4; n = n.parentElement, k++) { if (n.querySelectorAll('button[aria-label="Increase"]').length !== 1) break; const a = [...n.querySelectorAll('a[href]')].filter((x) => /-i\\.\\d+\\.\\d+|\\/product\\//.test(x.getAttribute('href')) && (x.innerText || '').trim().length > 10)[0]; if (a) return a; } return null; }`,
};
const FOOTER = 200;      // липкая нижняя панель корзины закрывает ~165 px

const RE = {
  selectAll: '^(Select All|Chọn Tất Cả) \\(\\d+\\)$',
  del: '^(Delete|Xóa)$',
  yes: '^(YES|Có|Đồng ý)$',
  add: '^(add to cart|thêm vào giỏ hàng|เพิ่มลงในตะกร้า)$',
  toast: 'has been added to your shopping cart|đã được thêm vào giỏ',
};
const isProduct = (p, shopid, itemid) => new RegExp(`-i\\.${shopid}\\.${itemid}$|/product/${shopid}/${itemid}$`).test(p);
/** Страница обычной выдачи. /mall/search сюда НЕ входит — там урезанный каталог. */
const isResults = (p) => String(p || '') === '/search';
/** Прокрутить страницу в начало колесом (по Shopee не переходим, только крутим). */
async function scrollToTop(pg) {
  for (let i = 0; i < 12 && (await pg.ev('scrollY')) > 60; i++) { H.wheel(-6); await sleep(rnd(500, 800)); }
}

/** Перелистнуть выдачу кнопкой «>» внизу списка. true — страница сменилась и карточки есть. */
async function nextResultsPage(pg) {
  const was = await pg.call(P.pageNo);
  if (!(await pg.ev(`!!(${H.el(P.nextPage)})()`))) return false;
  await H.clickEl(pg, H.el(P.nextPage), { label: 'следующая страница выдачи' });
  for (let i = 0; i < 15; i++) {
    await sleep(1000); noVerify(await state(pg));
    const now = await pg.call(P.pageNo).catch(() => was);
    if (now !== was && (await pg.call(P.cards).catch(() => 0)) > 0) return true;
  }
  return false;
}

/* Страница /verify — не всегда капча. 01.12.2026: поиск ушёл на /verify/traffic и через несколько
   секунд вернулся на выдачу (по словам владельца, там нужно было только нажать OK). Поэтому на
   /verify не падаем сразу: ждём до 25 с, простую кнопку подтверждения нажимаем один раз настоящим
   кликом (эта ветка на живой странице ещё не срабатывала — кнопку я не видел), а головоломку
   («перетащи фрагмент») и глухие отказы оставляем человеку. */
const RE_PUZZLE = 'drag|puzzle|slide|kéo|mảnh ghép|trượt';
const RE_CONFIRM = '^(ok|okay|đồng ý|xác nhận|continue|tiếp tục)$';
async function state(pg) {
  let st = await pg.call(P.state, R.emptyCart);
  if (!st.verify) return st;
  let clicked = false; let last = null;
  for (let i = 0; i < 25; i++) {
    await sleep(1000);
    const v = await pg.call(P.verifyInfo).catch(() => null);
    if (!v) continue;                                               // страница в переходе
    if (!v.verify) { await sleep(1500); return pg.call(P.state, R.emptyCart); }
    last = v;
    if (new RegExp(RE_PUZZLE, 'i').test(v.text)) break;
    if (!clicked && v.buttons.some((t) => new RegExp(RE_CONFIRM, 'i').test(t))) {
      await H.clickEl(pg, H.el(P.verifyConfirm, RE_CONFIRM), { label: 'кнопка подтверждения на странице проверки', top: 0, bottom: 0 });
      clicked = true;
    }
  }
  st = await pg.call(P.state, R.emptyCart).catch(() => ({ verify: true }));
  if (st.verify) st.verifyText = last ? `${last.text.slice(0, 160)} | кнопки: ${JSON.stringify(last.buttons)}` : '';
  return st;
}
const rows = async (pg) => JSON.parse(await pg.ev(ROWS_JS));

function noVerify(st) {
  if (st.verify) throw new Error(`Shopee держит на странице проверки (/verify) — её проходит человек в окне контейнера; я дальше не иду. На странице: ${st.verifyText || '—'}`);
  return st;
}

/** Вкладка Shopee на экране; если на экране другая — долистать до неё Ctrl+Tab. */
async function shopeePage() {
  H.ensureTools();
  const onShopee = (t) => new URL(t.url).host === R.host;
  const v = await H.switchTo(onShopee);
  if (!v) throw new Error(`в браузере контейнера нет вкладки ${R.host} — открой её в окне http://localhost:3011 (по адресу я не хожу)`);
  noVerify(await state(v.pg));
  return v.pg;
}

/** Открыть корзину: по значку в шапке; если уже в корзине — обновить страницу клавишей F5. */
async function openCart(pg, { reload = true } = {}) {
  const st = noVerify(await state(pg));
  if (st.path === '/cart') {
    if (!reload) { const r = await rows(pg).catch(() => []); if (r.length || st.empty) return { st, rows: r }; }
    H.key('F5'); await sleep(2500);
  } else {
    await H.clickEl(pg, H.el(P.cartIcon), { label: 'значок корзины', top: 0, bottom: 0 });
  }
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const s = noVerify(await state(pg).catch(() => ({ path: '' })));
    if (s.path !== '/cart') continue;
    const r = await rows(pg).catch(() => []);
    if (r.length || s.empty) return { st: s, rows: r };
  }
  throw new Error('корзина не открылась за 20 с');
}

async function cart() {
  const pg = await shopeePage();
  try { const c = await openCart(pg); return { items: c.rows.length, rows: c.rows }; } finally { pg.close(); }
}

/** Состояние карточки товара (кнопка, варианты, количество, счётчик корзины, сообщение). */
const pdpState = (pg) => pg.call(P.pdp, RE.add, RE.toast);

/** Строка по номеру из вывода cart; дальше её узнаём по названию и варианту, а не по номеру. */
async function pickRow(pg, idx) {
  const c = await openCart(pg, { reload: false });
  const row = c.rows[idx];
  if (!row) throw new Error(`в корзине нет строки ${idx} (строк: ${c.rows.length})`);
  return { row, key: (r) => r.name === row.name && r.variant === row.variant, before: c.rows };
}
const indexOf = async (pg, key) => (await rows(pg)).findIndex(key);

/** qty <строка> <сколько>: кнопками «+» и «−» в строке, по одному нажатию со сверкой после каждого. */
async function qty(idx, target) {
  if (!(target >= 1)) throw new Error('количество меньше 1 — это удаление, для него rm');
  const pg = await shopeePage();
  try {
    const { row, key } = await pickRow(pg, idx);
    const from = Number(row.qty); let cur = from;
    for (let n = 0; cur !== target && n < 60; n++) {
      const i = await indexOf(pg, key); if (i < 0) throw new Error('строка пропала из корзины');
      const dir = cur < target ? 'inc' : 'dec';
      await H.clickEl(pg, rowEl(i, PICK[dir]), { label: `${dir === 'inc' ? '+' : '−'} в строке ${i}`, bottom: FOOTER });
      let now = cur;
      for (let k = 0; k < 8 && now === cur; k++) { await sleep(500); const r = (await rows(pg)).find(key); now = r ? Number(r.qty) : cur; }
      noVerify(await state(pg));
      if (now === cur) throw new Error(`количество не меняется дальше ${cur} (остаток на складе или лимит)`);
      cur = now; await sleep(rnd(500, 900));
    }
    return { action: 'qty', row: idx, name: row.name, variant: row.variant, from, to: cur, rows: await rows(pg) };
  } finally { pg.close(); }
}

/** rm <строка>: «Delete» в строке; если Shopee спросит подтверждение — нажать его. */
async function rm(idx) {
  const pg = await shopeePage();
  try {
    const { row, key, before } = await pickRow(pg, idx);
    await H.clickEl(pg, rowEl(idx, PICK.del), { label: `Delete в строке ${idx}`, bottom: FOOTER });
    await sleep(rnd(1500, 2200));
    let dialog = null;
    if ((await indexOf(pg, key)) >= 0) {
      dialog = await pg.call(P.dialog, RE.yes);
      if (dialog) await H.clickEl(pg, H.el(P.button, RE.yes, 'any'), { label: 'подтверждение удаления строки', top: 0, bottom: 0 });
    }
    for (let k = 0; k < 12; k++) {
      await sleep(700); noVerify(await state(pg));
      const now = await rows(pg);
      if (!now.some(key) && now.length === before.length - 1) return { action: 'rm', row: idx, removed: { name: row.name, variant: row.variant }, dialog, result: 'removed', rows: now };
    }
    return { action: 'rm', row: idx, dialog, result: 'not-removed', rows: await rows(pg) };
  } finally { pg.close(); }
}

/** open <строка>: открыть товар строки в соседней вкладке средним кликом по названию.
 *  Делать ДО удаления: потом до карточки останется только поиск, а он товар находит не всегда. */
async function openRow(idx) {
  const pg = await shopeePage();
  try {
    const { row } = await pickRow(pg, idx);
    const had = (await H.tabs()).map((t) => t.id);
    await H.clickEl(pg, rowEl(idx, PICK.name), { btn: 'middle', label: `название товара в строке ${idx}`, bottom: FOOTER });
    let nt = null;
    for (let k = 0; k < 15 && !nt; k++) { await sleep(1000); nt = (await H.tabs()).find((t) => !had.includes(t.id)) || null; }
    if (!nt) return { action: 'open', row: idx, result: 'no-tab' };
    await sleep(6000);
    const t = (await H.tabs()).find((x) => x.id === nt.id) || nt; const g = await H.attach(t);
    try {
      const s = await g.call(P.pdp, RE.add, RE.toast);
      return { action: 'open', row: idx, name: row.name, result: s.verify ? 'verify' : (s.hasAdd ? 'opened' : 'not-ready'), url: decodeURIComponent(t.url).split('?')[0], title: s.h1.slice(0, 70) };
    } finally { g.close(); }
  } finally { pg.close(); }
}

/** Удалить из корзины всё: «Select All» → «Delete» → подтверждение. */
async function clear() {
  const pg = await shopeePage();
  try {
    const c = await openCart(pg);
    if (!c.rows.length) return { action: 'clear', removed: 0, result: 'already-empty' };
    const n = c.st.selectAll || c.rows.length;
    if (!c.st.allChecked) { await H.clickEl(pg, H.el(P.button, RE.selectAll, 'footer'), { label: 'Select All', bottom: 0 }); await sleep(rnd(1500, 2200)); }
    const s1 = await state(pg);
    if (!s1.allChecked || s1.totalItems !== n) throw new Error(`выбрано не всё (отмечено «все»: ${s1.allChecked}, в итоге ${s1.totalItems} из ${n}) — Delete не нажимаю`);
    await H.clickEl(pg, H.el(P.footerDelete, RE.selectAll, RE.del), { label: 'Delete нижней панели', bottom: 0 }); await sleep(rnd(1600, 2300));
    const dlg = await pg.call(P.dialog, RE.yes);
    if (!dlg || !new RegExp(`\\b${n}\\b`).test(dlg)) throw new Error(`диалог удаления не тот или не появился: ${JSON.stringify(dlg)} — подтверждение не нажимаю`);
    await H.clickEl(pg, H.el(P.button, RE.yes, 'any'), { label: 'подтверждение удаления', top: 0, bottom: 0 });
    for (let i = 0; i < 15; i++) {
      await sleep(1000);
      const s = noVerify(await state(pg));
      if (s.empty && !(await rows(pg)).length) return { action: 'clear', removed: n, dialog: dlg, result: 'empty' };
    }
    return { action: 'clear', removed: null, dialog: dlg, result: 'not-empty', rows: await rows(pg) };
  } finally { pg.close(); }
}

/** Поиск через интерфейс: клик в поле поиска Shopee, набор запроса по буквам, Enter, ожидание выдачи.
 *  Если выдача по этому же запросу (первая страница) уже на экране — заново не ищем: каждый поиск
 *  идёт в счёт, который 30.11.2026 довёл до проверки. Возвращает набранный текст. */
/** Уйти с mall-выдачи на главную кликом по логотипу.
 *
 *  /mall/search ищет только по магазинам Mall. 16.12.2026 по запросу «bột lúa mạch đen
 *  nguyên cám» он дал 61 карточку БЕЗ нужного товара, а обычный поиск его находил.
 *  Без этого выхода add честно, но ложно сообщал «товара нет на первой странице». */
async function leaveMall(pg) {
  if (!/^\/mall\//.test((await state(pg)).path)) return false;
  await scrollToTop(pg);
  if (!(await pg.ev(`!!(${H.el(P.logo)})()`))) throw new Error('мы на /mall/search, а логотипа в шапке нет — уйти с mall-выдачи нечем');
  await H.clickEl(pg, H.el(P.logo), { label: 'логотип Shopee (уйти с Mall)', top: 0, bottom: 0 });
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const s = noVerify(await state(pg).catch(() => ({ path: '' })));
    if (!/^\/mall\//.test(s.path)) return true;
  }
  throw new Error('после клика по логотипу всё ещё на /mall/');
}

async function typeSearch(pg, query) {
  await leaveMall(pg);                                               // mall-выдача ищет по урезанному каталогу
  let typed = H.typable(query);
  const same = (x) => String(x || '').normalize('NFC').toLowerCase() === typed.toLowerCase();
  /* Только /search. /mall/search — ДРУГАЯ выдача: только магазины Mall.
     16.12.2026 по одному и тому же запросу обычный поиск дал нужный товар, а /mall/search —
     61 карточку б��з него. Если считать mall-выдачу результатом, скилл молча ищет по
     урезанному каталогу и врёт, что товара нет. Выход с mall — leaveMall(). */
  const onResults = await pg.ev(`location.pathname === '/search' && !Number(new URLSearchParams(location.search).get('page') || 0) ? new URLSearchParams(location.search).get('keyword') : null`);
  if (!same(onResults)) {                                            // выдача по этому запросу уже на экране — заново не ищем
    /* Поле поиска лежит в шапке, а шапка видна только у верха документа. После
       чтения истории заказов страница остаётся прокрученной на 13 тысяч пикселей,
       и clickEl падал с «не докрутил до элемента: поле поиска» (14.12.2026). */
    await scrollToTop(pg);
    await H.clickEl(pg, H.el(P.searchInput), { label: 'поле поиска', top: 0, bottom: 0 });
    await sleep(rnd(300, 600)); H.combo('ctrl', 'a'); await sleep(rnd(200, 400));
    typed = await H.typeText(query); await sleep(rnd(400, 800));
    const got = await pg.ev(`(${H.src(P.searchInput)})()?.value`);
    if (String(got).normalize('NFC') !== typed) { H.combo('ctrl', 'a'); H.key('BackSpace'); throw new Error(`в поле поиска набралось не то: ${JSON.stringify(got)} вместо ${JSON.stringify(typed)} — поиск не запускаю`); }
    H.key('Return');
  }
  let n = 0;
  for (let i = 0; i < 20 && !n; i++) { await sleep(1000); const s = noVerify(await state(pg).catch(() => ({ path: '' }))); if (isResults(s.path)) n = await pg.call(P.cards).catch(() => 0); }
  if (!n) throw new Error('выдача поиска не появилась за 20 с');
  await sleep(rnd(900, 1600));
  return typed;
}

/** Дойти до карточки товара через интерфейс: открытая вкладка с ним либо поиск вводом и клик по карточке.
 *
 *  Поиск — дорогой и ненадёжный путь, по умолчанию смотрим одну страницу выдачи:
 *   — нужного товара на первой странице может не быть. 30.11.2026 заглушек 43580766.4602307294
 *     не было на первой странице по трём формулировкам, включая точное название с диакритикой
 *     (проверено прямым чтением ссылок). Страницы 2–3 тогда смотрел сломанный фильтр карточек,
 *     так что про них ничего не известно. Чёрный лак по точному названию нашёлся на первой;
 *   — серия поисков вызывает проверку и при настоящих нажатиях: 8 страниц выдачи с прокруткой
 *     до конца за ~12 минут — и следующий же переход (плитка магазина) ушёл на /verify/traffic/error.
 *  Поэтому карточки надо открыть ДО того, как чистить корзину (средний клик по названию в
 *  корзине открывает товар в соседней вкладке), а не искать их потом. */
async function openProduct(pg, { shopid, itemid, query, pages = 1 }) {
  if (isProduct((await state(pg)).path, shopid, itemid)) return { pg, via: 'already-open' };
  const other = await H.switchTo((t) => new URL(t.url).host === R.host && isProduct(decodeURIComponent(new URL(t.url).pathname), shopid, itemid));
  if (other) { pg.close(); return { pg: other.pg, via: 'open-tab' }; }
  const back = await H.switchTo((t) => t.id === pg.tab.id);          // вернуться на исходную вкладку
  if (back) back.pg.close();
  if (!query) throw new Error('товар не открыт ни в одной вкладке, а для поиска нужен текст: добавь --query "название товара"');

  const typed = await typeSearch(pg, query);
  const link = H.el(P.cardLink, shopid, itemid);
  let found = false; let pageSeen = 1;
  for (; ; pageSeen++) {
    for (let i = 0; i < 14 && !found; i++) {                         // выдача ленивая: карточки появляются по мере прокрутки
      found = await pg.ev(`!!(${link})()`);
      if (!found) { const g = await H.geo(pg); H.moveTo(g.iw / 2 + rnd(-200, 200), g.cy + rnd(420, 560)); H.wheel(5); await sleep(rnd(900, 1400)); noVerify(await state(pg)); }
    }
    if (found || pageSeen >= pages) break;
    if (!(await nextResultsPage(pg))) break;
    await sleep(rnd(900, 1500));
  }
  if (!found) throw new Error(`товара ${shopid}.${itemid} нет на первых ${pageSeen} стр. выдачи по запросу ${JSON.stringify(typed)} — уточни --query`);
  await H.clickEl(pg, link, { label: 'карточка товара в выдаче', at: [rnd(0.35, 0.65), rnd(0.2, 0.4)] });
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const v = await H.visible(); if (!v) continue;                    // карточка могла открыться в новой вкладке
    const s = await v.pg.call(P.pdp, RE.add, RE.toast).catch(() => null);
    if (s && s.verify) { v.pg.close(); noVerify(s); }
    if (s && isProduct(s.path, shopid, itemid) && s.h1 && s.hasAdd) { if (v.tab.id !== pg.tab.id) pg.close(); return { pg: v.pg, via: `search-page-${pageSeen}`, query: typed }; }
    v.pg.close();
  }
  throw new Error('карточка товара не открылась за 20 с после клика');
}

/** add: дойти до карточки, выбрать варианты (по одному на ярус), выставить количество, нажать «Add To Cart». */
async function add({ shopid, itemid, query, variants = [], qty = 1, pages = 1 }) {
  let pg = await shopeePage();
  try {
    const op = await openProduct(pg, { shopid, itemid, query, pages }); pg = op.pg;
    const pdp = () => pdpState(pg);
    let s = null;
    for (let i = 0; i < 15; i++) { s = noVerify(await pdp()); if (s.hasAdd && (s.variants.length || !variants.length)) break; await sleep(1000); }
    if (!s.hasAdd) throw new Error('на карточке нет кнопки «Add To Cart»');
    const picked = [];
    for (const label of variants) {
      const v = s.variants.find((x) => x.label === String(label).replace(/\s+/g, ' ').trim());
      if (!v) throw new Error(`нет варианта ${JSON.stringify(label)}; есть: ${JSON.stringify(s.variants.map((x) => x.label))}`);
      if (v.disabled) throw new Error(`вариант ${JSON.stringify(label)} недоступен (распродан)`);
      if (!v.selected) { await H.clickEl(pg, H.el(P.variantBtn, label), { label: `вариант ${label}` }); await sleep(rnd(1600, 2400)); }
      s = noVerify(await pdp());
      if (!s.variants.find((x) => x.label === v.label)?.selected) throw new Error(`вариант ${JSON.stringify(label)} после нажатия не выбран — в корзину не кладу`);
      picked.push(v.label);
    }
    if (!variants.length && s.variants.length && !s.variants.some((x) => x.selected)) throw new Error(`у товара есть варианты, укажи --variant; есть: ${JSON.stringify(s.variants.filter((x) => !x.disabled).map((x) => x.label))}`);
    for (let i = 0; s.qty !== qty && i < 60; i++) {
      const dir = s.qty < qty ? 'Increase' : 'Decrease'; const before = s.qty;
      await H.clickEl(pg, H.el(P.stepper, dir), { label: `количество ${dir}` }); await sleep(rnd(700, 1100));
      s = await pdp(); if (s.qty === before) throw new Error(`количество не меняется дальше ${before} (остаток на складе?)`);
    }
    if (s.qty !== qty) throw new Error(`количество на карточке ${s.qty}, нужно ${qty}`);
    if (s.addDisabled) throw new Error('кнопка «Add To Cart» неактивна');
    const before = s.badge;
    await H.clickEl(pg, H.el(P.button, RE.add, 'any'), { label: 'Add To Cart' });
    let toast = false; let after = before;
    for (let i = 0; i < 12; i++) { await sleep(400); s = await pdp(); toast = toast || s.toast; after = s.badge; if (toast && i >= 5) break; }
    noVerify(s);
    const grew = before !== null && after !== null && after > before;
    return { action: 'add', item: `${shopid}.${itemid}`, name: s.h1.slice(0, 70), reached_via: op.via, variants: picked, qty,
      result: (toast || grew) ? 'added' : 'not-added', confirmed_by: toast ? 'toast' : grew ? 'badge' : null, cart_badge_before: before, cart_badge_after: after };
  } finally { pg.close(); }
}

const SEARCH_READ_JS = fs.readFileSync(path.join(__dirname, 'js', 'search_read.js'), 'utf8');

/* ---------- навигация по интерфейсу вместо перехода по адресу ----------

   go() на shopee.vn запрещён в container.cjs: замерено 14.12.2026 — переход из кода
   на карточку давал /verify/captcha, а та же карточка, открытая кликом в выдаче — нет.
   Всё, что раньше ходило по адресу (item, reviews, orders), идёт отсюда: через шапку
   и меню аккаунта настоящими нажатиями.

   Что осталось непереведённым: --query для истории заказов (серверный поиск Шопи).
   Его поле — React-контрол, и вводить туда текст надо теми же руками, что и в поиск;
   не сделано, потому что проверять не на чем: нужен заказ, которого нет на первом
   экране. Пока честно падает, а не делает вид, что искало. */

/** Открыть «My Purchase» через меню аккаунта в шапке.
 *  type: null — все, иначе номер вкладки (6 все, 9 к оплате, 7 отправить, 8 получить, 3 завершённые, 4 отменённые). */
async function goPurchase(pg, type = null) {
  const st = await state(pg);
  if (!st.verify && /^\/user\/purchase/.test(st.path)) {
    if (type === null || !String(st.path).includes('/user/purchase')) return st;
  }
  // откуда угодно: сначала в шапку, потом в меню аккаунта
  await scrollToTop(pg).catch(() => {});
  const box = H.el(P.accountBlock);
  if (!(await pg.ev(`!!(${box})()`))) throw new Error('в шапке не нашёлся блок аккаунта — страница не та или не догрузилась');
  await H.clickEl(pg, box, { label: 'меню аккаунта', top: 0, bottom: 0 });
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const s = noVerify(await state(pg).catch(() => ({ path: '' })));
    if (/^\/user\/purchase/.test(s.path)) break;
  }
  const s0 = noVerify(await state(pg));
  if (!/^\/user\/purchase/.test(s0.path)) throw new Error(`меню аккаунта не привело к заказам (сейчас ${s0.path})`);
  if (type !== null) {
    /* вкладка статуса — ссылка вида /user/purchase/?type=8; клик по ней, а не ввод адреса */
    const tab = H.el((t) => {
      const a = [...document.querySelectorAll('a[href*="type="]')].find((x) => String(x.getAttribute('href')).includes(`type=${t}`) && x.getBoundingClientRect().width > 20);
      return a || null;
    }, String(type));
    if (await pg.ev(`!!(${tab})()`).catch(() => false)) {
      await H.clickEl(pg, tab, { label: `вкладка заказов type=${type}`, top: 0, bottom: 0 });
      for (let i = 0; i < 15; i++) {
        await sleep(1000);
        const s = noVerify(await state(pg).catch(() => ({ path: '' })));
        if (String(s.path).includes(`type=${type}`)) return s;
      }
    }
  }
  return noVerify(await state(pg));
}

/** Прочитать карточку товара, открытую в любой вкладке: из корзины (open_row)
 *  или из выдачи (add). Ничего не навигирует. */
async function readPdp({ shopid, itemid, query }) {
  const pg = await shopeePage();
  try {
    const op = await openProduct(pg, { shopid, itemid, query });
    const p = op.pg;
    await sleep(rnd(1200, 2000));
    const d = JSON.parse(await p.ev(`(${H.src(P.pdpRead)})()`));
    return { action: 'item', item: `${shopid}.${itemid}`, reached_via: op.via, ...d };
  } finally { pg.close(); }
}

/** Прочитать отзывы на уже открытой карточке: переключить вкладки звёзд и снять текст.
 *  Карточка должна быть открыта (add/open_row); поиск по адресу не делаем. */
async function readReviews({ shopid, itemid, query, stars }) {
  const pg = await shopeePage();
  try {
    const op = await openProduct(pg, { shopid, itemid, query });
    const p = op.pg;
    for (let i = 0; i < 12; i++) {                                    // раздел отзывов ленивый, доехать колесом
      const g = await H.geo(p); H.moveTo(g.iw / 2 + rnd(-200, 200), g.cy + rnd(300, 450)); H.wheel(6);
      await sleep(rnd(900, 1400));
      if (await p.ev(`/Product Ratings|Đánh Giá Sản Phẩm|Đánh giá sản phẩm/i.test(document.body.innerText)`)) break;
    }
    if (stars) {
      const tab = H.el((s) => {
        const want = new RegExp('^' + s + '\\s*(Star|Sao)', 'i');
        return [...document.querySelectorAll('div,button,span')].filter((x) => want.test((x.innerText || '').trim()) && (x.innerText || '').length < 24).pop() || null;
      }, String(stars));
      if (await p.ev(`!!(${tab})()`).catch(() => false)) {
        await H.clickEl(p, tab, { label: `вкладка ${stars} звёзд`, top: 0, bottom: 0 });
        await sleep(rnd(2500, 3500));
      }
    }
    const res = JSON.parse(await p.ev(`(${H.src(P.reviewsRead)})()`));
    if (!res.found) throw new Error('раздел отзывов не отрисовался — карточка не та или ещё грузится');
    return { action: 'reviews', item: `${shopid}.${itemid}`, reached_via: op.via, stars_filter: stars || 'all', source: 'hands-dom', text: res.text };
  } finally { pg.close(); }
}

/** search: набрать запрос в поле поиска и прочитать карточки первой страницы выдачи.
 *  Сетка виртуализована (содержимое есть только у видимых карточек), поэтому читаем на каждом
 *  шаге прокрутки колесом и накапливаем — как делает liveSearch. Возвращает сырые карточки. */
async function searchRead({ keyword, want = 60 }) {
  const pg = await shopeePage();
  try {
    const typed = await typeSearch(pg, keyword);
    const g = await H.geo(pg);
    H.moveTo(g.iw / 2 + rnd(-200, 200), g.cy + rnd(420, 560));
    await scrollToTop(pg);                                    // выдача могла остаться прокрученной с прошлого раза
    const byId = new Map(); let steps = 0;
    for (; steps < 14; steps++) {
      noVerify(await state(pg));
      for (const c of JSON.parse(await pg.ev(SEARCH_READ_JS))) byId.set(`${c.shopid}.${c.itemid}`, c);
      const atEnd = await pg.ev('scrollY + innerHeight >= document.documentElement.scrollHeight - 700');
      if (byId.size >= want || atEnd) break;
      H.wheel(5); await sleep(rnd(800, 1300));
    }
    return { typed, cards: [...byId.values()], steps };
  } finally { pg.close(); }
}

/** Прочитать историю заказов: открыть через меню аккаунта, листать вниз и накапливать.
 *  Возвращает текст страницы и ссылки на заказы — разбор остаётся в shopee.cjs. */
async function ordersRead({ type = null } = {}) {
  const pg = await shopeePage();
  try {
    const st = await goPurchase(pg, type);
    if (!/^\/user\/purchase/.test(st.path)) throw new Error(`не дошли до истории заказов (сейчас ${st.path})`);
    for (let i = 0; i < 30 && !(await pg.call(P.ordersState)).painted; i++) await sleep(1000);
    const text = await pg.ev(`document.body.innerText.replace(/\\n+/g, ' | ')`);
    const ids = await pg.call(P.ordersState).then((s) => s.orders);
    /* Список догружается бесконечной прокруткой; ?page=N Шопи игнорирует. */
    const seen = new Set(ids); let idle = 0;
    for (let step = 0; step < 40 && idle < 3; step++) {
      const before = seen.size;
      const g = await H.geo(pg); H.moveTo(g.iw / 2 + rnd(-150, 150), g.cy + rnd(300, 500));
      H.wheel(10); await sleep(rnd(1200, 1800));
      noVerify(await state(pg));
      for (const id of (await pg.call(P.ordersState)).orders) seen.add(id);
      idle = seen.size > before ? 0 : idle + 1;
    }
    const tail = await pg.ev(`document.body.innerText.replace(/\\n+/g, ' | ')`);
    return { text: tail.length > text.length ? tail : text, order_ids: [...seen], note: null };
  } finally { pg.close(); }
}

/** Из адреса товара — shopid/itemid и, если адрес с названием, текст для поиска. */
function parseProduct(url) {
  const u = decodeURIComponent(String(url));
  let m = u.match(/-i\.(\d+)\.(\d+)/);
  if (m) {
    const slug = (u.split('/').pop() || '').split('-i.')[0].replace(/-/g, ' ');
    return { shopid: m[1], itemid: m[2], query: H.typable(slug).split(' ').slice(0, 16).join(' ') || null };   // с диакритикой: без неё нужный товар из выдачи выпадал
  }
  m = u.match(/\/product\/(\d+)\/(\d+)/) || u.match(/^(\d+)\.(\d+)$/);
  if (m) return { shopid: m[1], itemid: m[2], query: null };
  throw new Error(`не разобрал товар из ${JSON.stringify(url)}: нужен адрес товара или shopid.itemid`);
}

module.exports = { cart, clear, add, qty, rm, openRow, searchRead, parseProduct, goPurchase, readPdp, readReviews, ordersRead };
