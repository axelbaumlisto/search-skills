/** Lazada Thailand — история заказов через внутренний Ultron-эндпоинт.
 *
 *  Почему не разбор DOM: у списка заказов 77 страниц и пагинация Next-UI, то есть
 *  77 кликов и разбор вёрстки. Вместо этого страница сама ходит POST-ом на
 *  /customer/api/sync/order-list с телом {ultronVersion:"2.0"}, и тот же запрос
 *  принимает page и pageSize. При pageSize=100 вся история снимается за ~8 запросов.
 *
 *  Как нашлись имена параметров: linkage.common.queryParams в ответе — это
 *  gzip+base64 с префиксом "^^$$<md5>{$_$}". Внутри лежит
 *  QueryBuyerOrderListRequest с полями tab/page/pageSize/chosenTimeLimit.
 *  Угадывать их не надо: pageNum, currentPage и pageIndex молча игнорируются,
 *  запрос отвечает success:true и всегда отдаёт первую страницу.
 *
 *  Браузер нужен живой и залогиненный: эндпоинт авторизуется кукой, а fetch
 *  идёт из самой страницы Лазады, поэтому кука подставляется сама.
 */
const path = require('path');


/** Реальный клик по элементу для React-интерфейсов Lazada/Shopee.
 *  `el.click()` даёт isTrusted=false, и React игнорирует его — вариант не выбирается,
 *  корзина не растёт, позиция не удаляется. Обход — полный набор событий
 *  pointerdown → mousedown → pointerup → mouseup → click с координатами.
 *  Проверено 03.10.2026: cart checkboxes и CONFIRM CART на cart.lazada.vn;
 *  08.10.2026: Add to Cart кладёт ровно x1, удаление из корзины работает.
 */
function realClickInDoc(el) {
  if (!el) return 'no-element';
  // Без el.click(): вместе с событием click ниже это два клика — товар ложился в корзину x2.
  const r = el.getBoundingClientRect();
  const opts = { bubbles: true, cancelable: true,
                 clientX: r.x + r.width / 2, clientY: r.y + r.height / 2,
                 pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 };
  el.dispatchEvent(new PointerEvent('pointerdown', opts));
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  el.dispatchEvent(new PointerEvent('pointerup', opts));
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.dispatchEvent(new MouseEvent('click', opts));
  return 'ok';
}
// Исходник клика для вставки в JS страницы: Node-функции там не видны.
const CLICK_SRC = realClickInDoc.toString();

// Браузер общий с шопи-скиллом, и берём его через browser.cjs — единственное
// место, где выбирается подложка: живой Chrome владельца (по умолчанию) или
// браузер на сервере (SHOPEE_BROWSER=remote). Раньше здесь требовался bridge.cjs
// напрямую, и Lazada не могла уйти с машины владельца: даже поиск, которому вход
// не нужен, открывал окно в его Chrome. В checkout берём соседний skill;
// fallback нужен только для раздельной установки через ~/.pi.
const fs = require('fs');
const LOCAL_BRIDGE = path.resolve(__dirname, '../../shopee/scripts/browser.cjs');
const INSTALLED_BRIDGE = path.join(process.env.HOME || '', '.pi/agent/skills/shopee-search/scripts/browser.cjs');
const BRIDGE = fs.existsSync(LOCAL_BRIDGE) ? LOCAL_BRIDGE : INSTALLED_BRIDGE;
if (!fs.existsSync(BRIDGE)) throw new Error('Shopee shared Chrome bridge is not installed');
const bridge = require(BRIDGE);

// Страна — одной переменной LAZADA_REGION (th по умолчанию, vn — Вьетнам).
// Копировать скилл под вторую страну нельзя: отличаются только хост,
// валюта и слова в интерфейсе, всё остальное у Лазады общее.
const REGIONS = {
  th: {
    host: 'my.lazada.co.th', shop: 'www.lazada.co.th', cart: 'cart.lazada.co.th',
    cur: '฿',
    // «1,234.50»: запятая — тысячи, точка — копейки
    num: (s) => Number(String(s).replace(/[^\d.]/g, '')),
    sold: /([\d.,]+)\s*(?:sold|ขายแล้ว)/i,
    addBtn: ['add to cart', 'หยิบใส่ตะกร้า'],
    added: /added to cart|หยิบใส่ตะกร้าเรียบร้อย/i,
    confirm: ['remove', 'ลบ', 'ok', 'confirm'],
  },
  vn: {
    host: 'my.lazada.vn', shop: 'www.lazada.vn', cart: 'cart.lazada.vn',
    cur: '₫',
    // «184.536»: точка — тысячи, дробной части у донга нет
    num: (s) => Number(String(s).replace(/[^\d]/g, '')),
    sold: /([\d.,]+)\s*(?:sold|đã bán)/i,
    addBtn: ['add to cart', 'thêm vào giỏ hàng', 'mua ngay'],
    added: /added to cart|đã thêm vào giỏ hàng|thêm vào giỏ hàng thành công/i,
    confirm: ['remove', 'xóa', 'xoá', 'đồng ý', 'ok', 'confirm'],
  },
};
const REGION = (process.env.LAZADA_REGION || 'th').toLowerCase();
const R = REGIONS[REGION];
if (!R) throw new Error(`неизвестный LAZADA_REGION=${REGION}, доступны: ${Object.keys(REGIONS).join(', ')}`);

const HOST = R.host;
const SHOP_HOST = R.shop;
const CART_HOST = R.cart;
const ORDERS_URL = `https://${HOST}/customer/order/index/`;
const CART_URL = `https://${CART_HOST}/cart`;
const API = '/customer/api/sync/order-list';
const CUR = R.cur;

const TABS = ['ALL', 'TO_PAY', 'TO_SHIP', 'TO_RECEIVE', 'TO_REVIEW'];

/** Открыть страницу заказов, если браузер не на ней: fetch должен идти с её домена. */
// Регион проверяем по TLD, а не по слову «lazada»: вкладка lazada.vn проходила
// проверку и все запросы Таиланда уходили в .vn — API отвечал HTML логина.
const GOOD_TLD = REGION === 'th' ? '.co.th' : '.vn';

/* ---------- Хождение по интерфейсу, без адресов ----------
 * Правило владельца (21.12.2026): по Lazada НЕ ходим прямыми адресами — только
 * поле поиска, карточки, кнопки и ссылки в шапке. location.assign('catalog/?q=...')
 * — это то же самое, что ввести адрес в строку. Единственное исключение —
 * стартовая главная (мы и так на about:blank после чистки вкладки).
 */
const SITE = `https://${SHOP_HOST}/`;

async function uiPage() {
  if (typeof bridge.getPage !== 'function') {
    throw new Error('нужен контейнерный драйвер (SHOPEE_BROWSER=container) — только он отдаёт объект страницы');
  }
  return await bridge.getPage();
}

/** Стоим на своём домене; если нет — заходим на главную (не на адрес страницы). */
async function uiEnsureSite(p) {
  const host = await p.evaluate(() => location.host).catch(() => '');
  if (host.endsWith(GOOD_TLD)) return;
  await p.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await bridge.sleep(3500);
}

/** Поиск через поле в шапке: клик по #q → набрать → Enter → дождаться карточек. */
async function uiSearch(p, query) {
  let inp = await p.$('#q').catch(() => null);
  if (!inp) {
    await p.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await bridge.sleep(3000);
    inp = await p.$('#q').catch(() => null);
  }
  if (!inp) throw new Error('нет поля поиска #q на Lazada');
  await inp.click({ timeout: 8000 }).catch(() => {});
  await bridge.sleep(200);
  await p.keyboard.press('Control+A').catch(() => {});
  await p.keyboard.type(String(query));
  await bridge.sleep(250);
  await p.keyboard.press('Enter');
  for (let i = 0; i < 40; i++) {
    await bridge.sleep(700);
    const n = await p.evaluate(() => document.querySelectorAll('[data-qa-locator=product-item]').length).catch(() => 0);
    if (n > 0) { await bridge.sleep(1200); return n; }
  }
  throw new Error(`выдача Lazada по «${query}» не появилась за 28 с`);
}

/** Открыть карточку товара кликом: если не на ней — ищем по названию из слага
 *  ссылки и кликаем по карточке с этим id. */
async function uiOpenProduct(p, url, match = null) {
  const here = await p.evaluate(() => location.href).catch(() => '');
  const id = (String(url).match(/-i(\d+)/) || [])[1];
  if (id && here.includes(`-i${id}`)) return;                       // уже на карточке
  const slug = (String(url).match(/\/([^/]+?)-i\d+/) || [])[1] || '';
  const slugQ = slug && slug !== 'pdp' ? slug.replace(/-/g, ' ') : '';
  const q = match || slugQ;
  if (!q) throw new Error(`у ссылки ${url} нет названия в адресе — дай слова для поиска: --match "<запрос>"`);
  await uiSearch(p, q);
  const sel = `a[href*="-i${id}"]`;
  const n = await p.evaluate((s) => document.querySelectorAll(s).length, sel).catch(() => 0);
  if (!n) throw new Error(`товар i${id} не нашёлся в выдаче по «${q}» — открой карточку руками`);
  await p.click(sel, { timeout: 8000 });
  for (let i = 0; i < 30; i++) {
    await bridge.sleep(600);
    const u = await p.evaluate(() => location.href).catch(() => '');
    if (u.includes(`-i${id}`)) { await bridge.sleep(2500); return; }
  }
  throw new Error(`после клика по карточке i${id} не открылась страница товара`);
}

async function ensurePage() {
  const p = await uiPage();
  await uiEnsureSite(p);
  const here = String(await p.evaluate(() => location.href).catch(() => '')) || '';
  if (here.includes('/customer/order')) return;
  /* Ссылка My Orders лежит в дропдауне аккаунта и до его открытия
     visibility:hidden — elementHandle.click() по ней висит 30 с и падает
     («element is not visible»). Замерено 27.12.2026 в контейнере:
     наведение не помогает, меню открывается только кликом по имени аккаунта
     («…'S ACCOUNT» / «บัญชีของฉัน»), после него внутри .account-item-anchor
     все пункты visible. Тогда и кликаем по «My Orders». */
  const opened = await p.evaluate(() => {
    const a = document.querySelector('a[href*="customer/order/index"]');
    if (a && getComputedStyle(a).visibility === 'visible') return true;   // уже в меню
    const name = [...document.querySelectorAll('span')]
      .find((s) => /account|บัญชี/i.test(s.innerText || '') && s.getBoundingClientRect().width > 0);
    if (!name) return false;
    name.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    return true;
  }).catch(() => false);
  if (!opened) throw new Error('нет ссылки на заказы: не нашлось и имени аккаунта — открой My Orders руками');
  await bridge.sleep(900);
  const link = await p.$('a[href*="customer/order/index"]');
  if (!link) throw new Error('нет ссылки на заказы в меню аккаунта — открой My Orders руками');
  await link.click({ timeout: 8000 }).catch(async (e) => {
    const vis = await link.evaluate((el) => getComputedStyle(el).visibility).catch(() => '?');
    throw new Error(`клик по My Orders не прошёл (visibility=${vis}): ${String(e.message || e).slice(0, 100)}`);
  });
  for (let i = 0; i < 30; i++) {
    await bridge.sleep(600);
    const u = String(await p.evaluate(() => location.href).catch(() => '')) || '';
    if (u.includes('/customer/order')) { await bridge.sleep(1500); return; }
  }
  throw new Error('после клика по «My Orders» страница заказов не открылась');
}

/** Один запрос страницы заказов. runJS отдаёт результат синхронно, поэтому
 *  промис разрешаем внутри страницы и забираем из window по метке. */
async function fetchPage(page, pageSize, tab) {
  const slot = `__lzd_${Date.now()}_${page}`;
  await bridge.runJS(`(() => { window.${slot} = null;
    fetch(${JSON.stringify(API)}, {method:"POST", credentials:"include",
      headers:{"content-type":"application/json","accept":"application/json"},
      body: JSON.stringify({ultronVersion:"2.0", tab:${JSON.stringify(tab)},
        page:${page}, pageSize:${pageSize}})})
      .then(function(r){ return r.json(); })
      .then(function(j){
        if (!j || !j.success || !j.module) { window.${slot} = {err: "ответ без данных"}; return; }
        var d = j.module.data, shops = {}, out = [];
        Object.keys(d).forEach(function(k){
          if (k.indexOf("orderShop_") === 0) {
            var f = d[k].fields;
            // Человеческий статус (Delivered/Cancelled) живёт в магазине, а не в
            // позиции: у позиции есть только delivery.status = "success", это
            // технический признак доставки и он одинаков у отменённых тоже.
            var st = null;
            if (f.status && typeof f.status === "string") st = f.status;
            else if (f.status && f.status.text) st = f.status.text;
            else if (f.orderInfo && f.orderInfo.status) st = f.orderInfo.status;
            shops[String(f.shopGroupKey)] = {
              shop: f.name || null, shopLink: f.link || null, status: st,
              createdAt: (f.orderInfo && f.orderInfo.createdAt) || null
            };
          }
        });
        Object.keys(d).forEach(function(k){
          if (k.indexOf("orderItem_") !== 0) return;
          var f = d[k].fields, s = shops[String(f.groupId)] || {};
          out.push({
            orderId: String(f.tradeOrderId || ""),
            title: f.title || "",
            variation: (f.sku && f.sku.skuText) || null,
            price: typeof f.price === "string" ? f.price : (f.price && f.price.text) || null,
            qty: typeof f.quantity === "number" ? f.quantity
                 : (f.quantity && (f.quantity.text || f.quantity.value)) || null,
            status: s.status || null,
            delivery: (f.delivery && f.delivery.method) || null,
            date: s.createdAt || null,
            shop: s.shop, shopLink: s.shopLink,
            url: f.orderDetailUrl || f.itemUrl || null
          });
        });
        window.${slot} = {items: out};
      })
      .catch(function(e){ window.${slot} = {err: String(e).slice(0,140)}; });
    return 1; })()`);

  for (let i = 0; i < 40; i++) {
    await bridge.sleep(600);
    const raw = String(await bridge.runJS(`JSON.stringify(window.${slot})`) || 'null');
    if (raw && raw !== 'null' && raw !== 'undefined') {
      await bridge.runJS(`delete window.${slot}; 1`);
      const d = JSON.parse(raw);
      if (d.err) throw new Error(d.err);
      return d.items;
    }
  }
  throw new Error(`страница ${page}: ответа нет за 24 с`);
}

/** Вся история или её часть.
 *
 *  Конец списка определяется по «новых позиций не пришло», а не по размеру
 *  страницы: pageSize считает заказы, а ответ содержит позиции, их больше
 *  (100 заказов ≈ 126 позиций). Разовый сбой страницы не должен ронять всю
 *  выгрузку: пробуем второй раз, потом останавливаемся и отдаём собранное.
 */
async function orders({ pages = 20, pageSize = 100, tab = 'ALL', onPage = null } = {}) {
  if (!TABS.includes(tab)) throw new Error(`вкладка «${tab}»; есть: ${TABS.join(', ')}`);
  await ensurePage();
  const seen = new Set();
  const all = [];
  const notes = [];
  for (let p = 1; p <= pages; p++) {
    let items = null;
    for (let attempt = 1; attempt <= 2 && items === null; attempt++) {
      try {
        items = await fetchPage(p, pageSize, tab);
      } catch (e) {
        if (attempt === 2) notes.push(`страница ${p}: ${String(e.message || e).slice(0, 80)}`);
        else await bridge.sleep(2500);
      }
    }
    if (items === null) break;
    let added = 0;
    for (const it of items) {
      const key = it.orderId + '|' + it.title;
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(it);
      added++;
    }
    if (onPage) onPage(p, added, all.length);
    if (added === 0) break;
  }
  all.notes = notes;
  return all;
}

/** Фильтр по названию, магазину и варианту. Регистр и язык не важны.
 *  Слова разделяются пробелом или вертикальной чертой и ищутся по или: саму черту
 *  экранировать нельзя, иначе «touch|screen» ищется как одна строка целиком. */
function filter(items, query) {
  if (!query) return items;
  const words = query.split(/[\s|]+/).filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()[\]\\]/g, '\\$&'));
  const re = new RegExp(words.join('|'), 'i');
  return items.filter((it) => re.test([it.title, it.shop, it.variation].filter(Boolean).join(' ')));
}

/** Поиск по каталогу.
 *
 *  Читается отрисованная выдача: 40 карточек приходят сразу, виртуализации нет,
 *  и рендер не зависит от того, видима ли вкладка. У тайского Шопи наоборот —
 *  в скрытой вкладке сетка не строится вовсе, а его search API отдаёт 403 даже
 *  из настоящего браузера. Поэтому для Таиланда рабочий поиск — здесь.
 */
async function search(query, { sort = null, limit = 20 } = {}) {
  const fs = require('fs');
  const p = await uiPage();
  await uiEnsureSite(p);
  await uiSearch(p, query);
  if (sort) console.error('sort не поддержан: сортировка была параметром прямого URL, теперь только интерфейс');
  const reader = fs.readFileSync(path.join(__dirname, 'js/search_read.js'), 'utf8');
  const cards = JSON.parse(String(await bridge.runJS(reader)) || '[]');
  return cards.map(parseCard).filter((x) => x.name).slice(0, limit);
}

/** Текст карточки → поля.
 *
 *  Формат устойчив: название ~ цена ~ скидка ~ ваучер ~ «N sold» ~ «(N)» ~ город.
 *  Звёздного рейтинга в тексте НЕТ — он нарисован иконками, а «(89)» это число
 *  оценок. Первый попавшийся «5.6» в тексте — это диагональ 15.6", а не звёзды:
 *  наивная регулярка выдавала рейтинги 5.6★ и 8.5★.
 */
function parseCard(c) {
  const parts = c.text.split(' ~ ').map((x) => x.trim()).filter(Boolean);
  // Знак валюты стоит по-разному: в Таиланде слева (฿168.00),
  // во Вьетнаме справа (168.000 ₫). Ищем с любой стороны.
  const priceRaw = parts.find((x) => /^[฿₫]\s*[\d.,]+$/.test(x) || /^[\d.,]+\s*[฿₫]$/.test(x)) || null;
  const price = priceRaw ? R.num(priceRaw) : null;
  const sold = Number(((c.text.match(R.sold) || [])[1] || '').replace(/[.,]/g, '')) || 0;
  const reviews = Number((c.text.match(/\((\d+)\)/) || [])[1]) || 0;
  const name = parts[0] || '';
  const nit = Number((c.text.match(/(\d{3,4})\s*(?:nit|nits|นิต)/i) || [])[1]) || null;
  const inch = (name.match(/(\d{1,2}(?:[.,]\d)?)\s*(?:-?\s*inch|นิ้ว|["\u2019])/i) || [])[1] || null;
  const res = (name.match(/\b(4K|2\.?5K|2K|1440P|1080P|FHD|QHD)\b/i) || [])[1] || null;
  const touch = /touch|สัมผัส|ทัช/i.test(name);
  return {
    name, price, priceText: priceRaw, sold, reviews, nit, touch,
    res: res ? res.toUpperCase() : null,
    inch: inch ? inch.replace(',', '.') : null,
    city: parts[parts.length - 1] || null, url: c.url,
  };
}

/** Ссылка на товар из чего угодно: полный URL, короткий pdp-id, голый id. */
function productUrl(target) {
  const t = String(target || '').trim();
  if (/^https?:\/\//.test(t)) return t;
  const id = (t.match(/i(\d{6,})/) || [])[1];
  if (!id) throw new Error(`не похоже на товар: ${t}`);
  return `https://${SHOP_HOST}/products/pdp-i${id}.html`;
}

/** Содержимое корзины. */
async function cart() {
  const fs = require('fs');
  const p = await uiPage();
  await uiEnsureSite(p);
  const here = String(await p.evaluate(() => location.href).catch(() => '')) || '';
  if (!here.includes('cart.lazada')) {
    // значок корзины в шапке: сам <a> нулевого размера (иконка фоном), поэтому
    // кликаем по его видимому контейнеру .lzd-nav-cart
    const btn = (await p.$('.lzd-nav-cart').catch(() => null)) || (await p.$('a[href*="cart.lazada"]').catch(() => null));
    if (!btn) throw new Error('нет значка корзины в шапке — открой корзину руками');
    await btn.click();
    for (let i = 0; i < 30; i++) {
      await bridge.sleep(600);
      const u = String(await p.evaluate(() => location.href).catch(() => '')) || '';
      if (u.includes('cart.lazada')) { await bridge.sleep(2500); break; }
      if (i === 29) throw new Error('корзина Lazada не открылась после клика по значку');
    }
  }
  const reader = fs.readFileSync(path.join(__dirname, 'js/cart_read.js'), 'utf8');
  return JSON.parse(String(await bridge.runJS(reader)) || '{"items":[]}');
}

/** Положить товар в корзину.
 *
 *  Кнопка ищется по тексту, а не по классу: класс у неё
 *  add-to-cart-buy-now-btn, но рядом живёт add-to-cart у «Buy Now», и выбор по
 *  префиксу класса приводит к мгновенному оформлению заказа вместо корзины.
 *  Подтверждение — всплывающее «Added to cart successfully», сетевого ответа
 *  перехватить нельзя: запрос уходит мимо fetch и XHR.
 */
async function addToCart(target, { qty = 1, match = null } = {}) {
  const url = productUrl(target);
  const p = await uiPage();
  await uiEnsureSite(p);
  await uiOpenProduct(p, url, match);
  await bridge.sleep(1500);

  if (qty > 1) {
    await bridge.runJS(`(function(){ ${CLICK_SRC}
      var up = document.querySelector('[class*=next-number-picker-handler-up]');
      if (!up) return 'нет счётчика';
      for (var i = 1; i < ${Number(qty)}; i++) realClickInDoc(up);
      return 'ok';
    })()`);
    await bridge.sleep(1200);
  }

  // «Buy Now» рядом и тоже содержит слово «mua»: берём точное совпадение
  // по надписи корзины и никогда — по префиксу класса.
  const labels = JSON.stringify(R.addBtn.filter((t) => t !== 'mua ngay'));
  const clicked = String(await bridge.runJS(`(function(){ ${CLICK_SRC}
    var want = ${labels};
    var hit = null;
    document.querySelectorAll('button').forEach(function(el){
      var t = (el.innerText || '').trim().toLowerCase();
      if (want.indexOf(t) > -1) hit = el;
    });
    if (!hit) return 'кнопки «Add to Cart» нет — возможно, нужен выбор варианта';
    realClickInDoc(hit);
    return 'ok';
  })()`));
  if (clicked !== 'ok') throw new Error(clicked);

  await bridge.sleep(5000);
  const ok = String(await bridge.runJS(`(function(){
    var t = document.body.innerText;
    return ${R.added.toString()}.test(t) ? 'ok' : 'нет подтверждения';
  })()`));
  return { url, qty, confirmed: ok === 'ok' };
}

/** Убрать позицию: номер из cart() или кусок названия. */
async function removeFromCart(pick) {
  const before = await cart();
  const byIndex = /^\d+$/.test(String(pick));
  const target = byIndex
    ? before.items.find((i) => i.index === Number(pick))
    : before.items.find((i) => new RegExp(String(pick).replace(/[.*+?^${}()[\]\\]/g, '\\$&'), 'i')
      .test([i.title, i.variant].filter(Boolean).join(' ')));
  if (!target) throw new Error(`в корзине нет позиции «${pick}»`);

  await bridge.runJS(`(function(){ ${CLICK_SRC}
    var rows = document.querySelectorAll('.cart-item');
    var row = rows[${target.index - 1}];
    if (!row) return 'нет строки';
    var del = row.querySelector('[class*=automation-btn-delete], [class*=icon-Delete]');
    if (!del) return 'нет кнопки удаления';
    realClickInDoc(del);
    return 'ok';
  })()`);
  await bridge.sleep(2500);
  // Удаление всегда спрашивает подтверждение модалкой «Remove from cart»
  // с кнопками REMOVE и CANCEL. Без этого шага позиция остаётся на месте.
  await bridge.runJS(`(function(){ ${CLICK_SRC}
    var want = ${JSON.stringify(R.confirm)};
    var b = Array.prototype.slice.call(document.querySelectorAll('button, a, span[role=button]'))
      .find(function(e){ return want.indexOf((e.innerText||'').trim().toLowerCase()) > -1; });
    if (!b) return 'нет кнопки подтверждения';
    realClickInDoc(b);
    return 'ok';
  })()`);
  await bridge.sleep(4000);
  const after = await cart();
  return { removed: target, left: after.items.length };
}

module.exports = { orders, filter, fetchPage, ensurePage, search, parseCard,
  cart, addToCart, removeFromCart, productUrl, HOST, CUR, TABS, REGION,
  BRIDGE, LOCAL_BRIDGE, bridge };
