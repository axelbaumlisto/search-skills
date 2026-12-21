/* Драйвер браузера в контейнере clicker — тот же интерфейс, что у bridge.cjs.

   Зачем: локальный мост поднимает окно в Chrome владельца, отбирает фокус и
   ничего не умеет, когда экран мака заблокирован (вкладка получает
   visibilityState="hidden", SPA не гидрируется, запись в корзину молча
   не срабатывает). Здесь — свой Chromium внутри уже существующего контейнера,
   профиль на volume, CDP наружу через host-сеть.

   Скилл остаётся неизменным: меняется только подложка.

     SHOPEE_BROWSER=container     — этот драйвер

   Переменные:
     SHOPEE_CONTAINER             имя контейнера (default clicker-test)
     SHOPEE_CDP_PORT              порт CDP на хосте (default 9350)
     SHOPEE_CONTAINER_PROFILE     каталог профиля внутри контейнера
                                  (default /config/market-profile)
     SHOPEE_CONTAINER_IDLE_MIN    сколько минут простоя терпеть до
                                  выключения браузера (default 10)

   Браузер поднимается по требованию и гасится сам по простою: headless
   Chromium в контейнере занимает ~300-400 МБ, и держать его между задачами
   незачем. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NAME = process.env.SHOPEE_CONTAINER || 'market-browser';
const PORT = Number(process.env.SHOPEE_CDP_PORT || 9360);
// Порт внутри контейнера отличается от того, что проброшен на хост:
// docker port market-browser -> 9224/tcp -> 0.0.0.0:9360. Поэтому CDP для
// подключения снаружи идёт на PORT (9360), а Chromium внутри должен слушать
// INNER_PORT (9224), иначе наружу ничего не видно.
const INNER_PORT = Number(process.env.SHOPEE_CDP_INNER_PORT || 9223);
const CDP = `http://127.0.0.1:${PORT}`;
const PROFILE = process.env.SHOPEE_CONTAINER_PROFILE || '/config/.config/chromium';
const IDLE_MIN = Number(process.env.SHOPEE_CONTAINER_IDLE_MIN || 10);
const CHROME = '/usr/bin/chromium';
const STATE_DIR = path.join(os.homedir(), '.cache', 'search-skills');
const STATE = path.join(STATE_DIR, 'container-browser.json');
// Метка своей вкладки. Живёт в window.name: оно переживает навигацию
// (addInitScript при connectOverCDP после перехода НЕ срабатывает — замерено
// 21.12.2026: вкладка теряла метку, page() создавал новую, вкладки копились).
const OWN_MARK = 'shopee-container-1';
// Счётчик своих вкладок: после каждой команды должно оставаться ноль,
// свободных (помеченных) — не больше одной. Пишем в tabs.jsonl (история) и
// tabs.json (последнее значение), чтобы утечку было видно и можно было спросить
// «сколько сейчас твоих вкладок».
const TABS_STATE = path.join(STATE_DIR, 'tabs.json');
const TABS_LOG = path.join(STATE_DIR, 'tabs.jsonl');

const docker = (args, opts = {}) => execFileSync('docker', args, { stdio: 'pipe', timeout: 60000, ...opts }).toString().trim();

let _browser = null;
let _page = null;

async function cdpAlive(ms = 2000) {
  try {
    const r = await fetch(`${CDP}/json/version`, { signal: AbortSignal.timeout(ms) });
    return r.ok;
  } catch {
    return false;
  }
}

/** Отметка «браузером только что пользовались» — по ней сторож решает, пора ли гасить. */
function markUse() {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(STATE, JSON.stringify({ last: Date.now(), port: PORT, name: NAME }));
  } catch { /* отметка не критична */ }
}

/** Помеченные свои вкладки в контексте (не трогаем чужие вкладки владельца). */
async function ownTabs(ctx) {
  const mine = [];
  for (const p of ctx.pages()) {
    try {
      const v = await p.evaluate((m) => (window.__marketContainerTab === m || window.name === m) ? '1' : '', OWN_MARK);
      if (v === '1') mine.push(p);
    } catch { /* чужая или закрывающаяся */ }
  }
  return mine;
}

/** Счётчик вкладок: одна строка в tabs.jsonl + снимок в tabs.json. */
function tabsLog(ev, data) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const rec = { t: new Date().toISOString(), ev, ...data };
    fs.appendFileSync(TABS_LOG, JSON.stringify(rec) + '\n');
    fs.writeFileSync(TABS_STATE, JSON.stringify(rec));
  } catch { /* счётчик не должен ронять команду */ }
}

/** Сколько миллисекунд браузер простаивает. */
function idleMs() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    return Date.now() - Number(s.last || 0);
  } catch { return 0; }
}

/** Запустить Chromium в контейнере и дождаться CDP. Повторный вызов безопасен.
 *
 *  ВАЖНО про режим окна: контейнер market-browser — это полноценный GUI-десктоп
 *  (selkies + labwc), к которому владелец подключается браузером на :3011.
 *  Поэтому запускать надо БЕЗ --headless: headless-браузер не создаёт окна,
 *  и в веб-морде остаётся чёрный экран (проверено 30.11.2026: пользователь
 *  видел именно чёрный экран, потому что headless-инстанс держал профиль).
 *  Режим задаётся SHOPEE_HEADLESS=1, если когда-нибудь понадобится headless. */
async function start() {
  /* СНАЧАЛА гасим сиротские процессы, потом поднимаем свой.

     Замерено 30.11.2026: в контейнере жили ДВА независимых Chromium
     (crashpad-pid 9928 и 10267, 21 процесс, 1.26 ГБ) на ОДНОМ и том же
     --user-data-dir. Причина: start() проверял только живость CDP-порта,
     а браузер мог быть запущен вручную или остаться от прошлого запуска.
     Второй инстанс на том же профиле ломает SingletonLock и плодит дубли
     при каждом перезапуске. */
  const mains = () => {
    try {
      return docker(['exec', NAME, 'sh', '-c',
        "ps -eo pid,args | grep '[c]hromium' | grep -v 'type=' | grep -c remote-debugging-port"],
      { encoding: 'utf8' }).trim();
    } catch { return '0'; }
  };
  const n = Number(await mains()) || 0;
  if (n > 1) {
    // дубли — гасим всё и стартуем один чистый
    try { docker(['exec', NAME, 'pkill', '-f', 'chromium']); } catch { /* пусто */ }
    await sleep(3000);
  } else if (n === 1 && (await cdpAlive())) {
    markUse();
    return 'already up';
  }
  if (await cdpAlive()) { markUse(); return 'already up'; }
  const headless = process.env.SHOPEE_HEADLESS === '1';
  const args = [
    '--no-sandbox',
    ...(headless ? ['--headless=new'] : ['--ozone-platform=wayland']),
    /* WebGL через SwiftShader — это ПРОГРАММНЫЙ растеризатор, он жрёт CPU:
       замерено 30.11.2026 — 49-83% CPU на процесс, суммарно ~260% и вкладка
       перестаёт отвечать (ошибка в тесте: connectOverCDP Timeout 30s).
       Капчу он всё равно не снимает (A/B-тест: без него карточка тоже
       открывалась). Поэтому — только по явному запросу через SHOPEE_WEBGL=1. */
    ...(process.env.SHOPEE_WEBGL === '1'
      ? ['--enable-unsafe-swiftshader', '--use-angle=swiftshader',
         '--use-gl=angle', '--ignore-gpu-blocklist', '--disable-gpu-sandbox']
      : []),
    `--remote-debugging-port=${INNER_PORT}`,
    '--remote-debugging-address=0.0.0.0',
    '--remote-allow-origins=*',
    '--password-store=basic',
    '--simulate-outdated-no-au=Tue, 31 Dec 2099 23:59:59 GMT',
    '--test-type',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    // --start-maximized не работает без WM; окно задаём размером явно.
    '--window-size=1440,900',
    '--window-position=0,0',
    `--user-data-dir=${PROFILE}`,
    'about:blank',
  ].map((a) => `'${a}'`).join(' ');
  // GUI-режим требует окружение десктопа: Wayland-сокеты живут в /config/.XDG,
  // дисплей :0. Без XDG_RUNTIME_DIR Chromium не находит wayland-0 и падает
  // с «Failed to initialize Wayland platform» (проверено 30.11.2026).
  const env = headless
    ? ''
    : 'XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/config/.XDG} DISPLAY=:0 WAYLAND_DISPLAY=${WAYLAND_DISPLAY:-wayland-0} ';
  try {
    docker(['exec', '-d', NAME, 'sh', '-c',
      `rm -f ${PROFILE}/Singleton* 2>/dev/null; ${env}nohup ${CHROME} ${args} > /tmp/market-chromium.log 2>&1 &`]);
  } catch (e) {
    throw new Error(`контейнер ${NAME} недоступен: ${String(e.message || e).slice(0, 120)}`);
  }
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    if (await cdpAlive(1200)) { markUse(); return 'started'; }
  }
  throw new Error(`Chromium в ${NAME} не отдал CDP на порту ${PORT} (внутри ${INNER_PORT}) — смотри /tmp/market-chromium.log в контейнере`);
}

/** Погасить браузер. Профиль остаётся на volume, поэтому вход не теряется.
 *  ВАЖНО: НЕ закрывать последнюю вкладку и НЕ гасить процесс Chromium, если
 *  владелец работает в GUI (:3011) — иначе его живая сессия Shopee умирает
 *  вместе с окном (проверено 30.11.2026). */
async function stop() {
  if (_page && !_page.isClosed()) await _page.close().catch(() => {});
  if (_browser) await _browser.close().catch(() => {});
  _browser = null; _page = null;
  return 'stopped';
}

/** Сторож простоя: один detached процесс на всех, сам выходит, когда гасить нечего. */
function ensureIdleGuard() {
  const guard = path.join(__dirname, 'container-browser.sh');
  if (!fs.existsSync(guard)) return;
  try { execFileSync('bash', [guard, 'watch'], { stdio: 'ignore', timeout: 5000 }); } catch { /* уже сторожит */ }
}

async function page() {
  if (_page && !_page.isClosed()) return _page;
  await start();
  ensureIdleGuard();
  const { chromium } = require('playwright');
  _browser = await chromium.connectOverCDP(CDP);
  const ctx = _browser.contexts()[0] || (await _browser.newContext());
  // ЖЁСТКО ОДНА СВОЯ ВКЛАДКА: переиспользуем помеченную, иначе создаём новую.
  // Чужие вкладки НЕ ТРОГАЕМ: в GUI контейнера владелец держит свою сессию
  // (Shopee/Lazada), и закрытие его вкладок = потеря работы.
  const mine = await ownTabs(ctx);
  let closedExtra = 0;
  if (mine.length > 1) {
    // свои лишние (от упавших запусков) закрываем — остаётся одна вкладка
    for (const extra of mine.slice(1)) { await extra.close().catch(() => {}); closedExtra++; }
  }
  tabsLog('open', { ownBefore: mine.length, closedExtra, total: ctx.pages().length });
  if (mine.length) {
    _page = mine[0];
    return _page;
  }
  _page = await ctx.newPage();
  await _page.addInitScript(() => { window.__marketContainerTab = 'shopee-container-1'; window.name = 'shopee-container-1'; });
  await _page.evaluate(() => { window.__marketContainerTab = 'shopee-container-1'; window.name = 'shopee-container-1'; }).catch(() => {});
  return _page;
}

async function runJS(js) {
  const p = await page();
  markUse();
  const v = await p.evaluate(js);
  return typeof v === 'string' ? v : JSON.stringify(v);
}

async function runFile(name, vars = {}) {
  let js = fs.readFileSync(path.join(__dirname, 'js', `${name}.js`), 'utf8');
  for (const [k, v] of Object.entries(vars)) js = js.split(`__${k}__`).join(v);
  if (js.includes('__CART_ROWS__')) js = js.split('__CART_ROWS__').join(fs.readFileSync(path.join(__dirname, 'js', '_cart_rows.js'), 'utf8'));
  return runJS(js);
}

const json = async (js) => { const s = await runJS(js); try { return JSON.parse(s); } catch { return s; } };
const jsonFile = async (n, v) => { const s = await runFile(n, v); try { return JSON.parse(s); } catch { return s; } };

/** Перейти на URL.
 *
 *  ВАЖНО (Shopee и прочие антибот-сайты): обычный page.goto шлёт CDP-навигацию
 *  без предшествующего доверенного действия, и Shopee отвечает
 *  /verify/captcha?scene=crawler_item (проверено 30.11.2026). Навигация из
 *  контекста самой страницы через location.assign этот флаг не поднимает.
 *  Поэтому сначала пробуем assign, а goto оставляем как резерв при пустом DOM.
 *  Для доменов из GOTO_OK (статика, свои сервисы) goto разрешён сразу. */
const GOTO_OK = /(^|\.)(lazada\.|lazada\.vn|wikipedia\.org|github\.com|google\.com)/i;

/* Домены, по которым навигация из кода запрещена полностью.

   Замерено 14.12.2026: контейнер с живой сессией, `go()` на shopee.vn/product/...
   → /verify/captcha. Тот же товар, открытый кликом по карточке в выдаче — без
   проверки. Причина та же, что у подставленных кликов: Shopee отличает переход
   «из кода» от перехода «по интерфейсу», и на первый отвечает проверкой.

   Поэтому для этих доменов go() не навигация, а ошибка: путь только через
   интерфейс (поле поиска, карточки, значок корзины, меню аккаунта) — это
   делают hands.cjs / hand-cart.cjs.                                  */
const NO_NAV = /(^|\.)(shopee|lazada)\.(vn|co\.th)$/i;

async function go(url, settleMs = 13000) {
  let host = '';
  try { host = new URL(String(url)).host; } catch { /* не абсолютный — навигации не будет */ }
  if (NO_NAV.test(host)) {
    throw new Error(`прямой переход на ${host} запрещён: Shopee отвечает на навигацию из кода страницей /verify, `
      + 'а Lazada — правило владельца (только поле поиска, карточки, кнопки). Ходить только через интерфейс — '
      + 'поле поиска, карточка в выдаче, значок корзины, меню аккаунта (см. hands.cjs, hand-cart.cjs, lazada.cjs).');
  }
  const p = await page();
  markUse();
  /* Shopee уводит документ на /verify/traffic через ~5с после загрузки
     (замерено 30.11.2026 и для /search, и для /product). После этого вкладка
     непригодна: любой evaluate падает с «Execution context was destroyed»,
     а DOM-чтение вернёт капчу. Поэтому если вкладка уже сидит на /verify —
     начинаем с чистого листа. */
  let target = p;
  if (/\/verify\//.test(p.url())) {
    await p.goto('about:blank', { timeout: 20000 }).catch(() => {});
  }
  const cur = p.url().split('#')[0];
  if (cur === String(url).split('#')[0]) return target;
  /* После location.assign старый execution context ЖИВ ещё мгновение и умирает
     при коммите нового документа. Первый же evaluate сразу после assign падал
     с «Execution context was destroyed» (воспроизведено 30.11.2026). Ждём
     коммит навигации и потом проверяем готовность с ретраем. */
  const committed = p.waitForEvent('framenavigated', { timeout: 60000 })
    .catch(() => null);
  await p.evaluate((u) => { window.location.assign(u); }, url).catch(() => {});
  await committed;
  /* Ждём ПОЯВЛЕНИЯ DOM, а не события загрузки.

     Замерено 30.11.2026: сразу после коммита навигации bodyLen=20 и ноль
     карточек — скрипт читал пустоту и падал. Через ~2.5с страница уже
     отрисована, а редирект на /verify случается позже (~5с).

     Поэтому опрашиваем саму страницу на непустой DOM с жёстким потолком.
     Ошибки evaluate глушим: контекст может смениться редиректом. */
  for (let i = 0; i < 20; i++) {
    const len = await p.evaluate(() => document.body ? document.body.innerText.length : 0)
      .catch(() => 0);
    if (len > 120) break;
    await sleep(250);
  }
  // Метка могла пропасть при переходе — возвращаем её на место, иначе
  // следующий вызов создаст ещё одну вкладку.
  await p.evaluate((m) => { window.__marketContainerTab = m; window.name = m; }, OWN_MARK).catch(() => {});
  return target;
}

/** Прокрутка колесом: ждём прирост высоты, а не фиксированную паузу. */
async function autoScroll({ steps = 10, everyMs = 700, px = 1400 } = {}) {
  const p = await page();
  markUse();
  let prev = await p.evaluate(() => document.body.scrollHeight);
  for (let i = 0; i < steps; i++) {
    await p.mouse.wheel(0, px);
    await p.waitForFunction((h) => document.body.scrollHeight > h, prev, { timeout: everyMs + 2000 }).catch(() => {});
    prev = await p.evaluate(() => document.body.scrollHeight);
  }
  await p.evaluate(() => window.scrollTo(0, 0));
}

const serverAlive = () => cdpAlive();
// В headless-браузере единственная вкладка всегда «видима», переключать нечего.
const showTab = () => false;
const hideTab = () => {};
// Признак для browser.cjs: отрисованный DOM здесь достоверен (вкладка одна и видима).
const domIsVisible = () => true;

/** Свернуть всё: закрыть единственную вкладку и отключиться от CDP.
 *  Вызывается в finally каждой команды, чтобы после работы не оставалось
 *  ни вкладок, ни висящего websocket. Сам Chromium в контейнере гасит
 *  сторож простоя (container-browser.sh watch). */
async function cleanup() {
  // Закрываем ТОЛЬКО свою помеченную вкладку. Раньше здесь закрывались все
  // вкладки контекста и сам браузер — это убивало живую сессию владельца в GUI
  // (http://localhost:3011), включая вход в Shopee.
  try {
    if (_page && !_page.isClosed()) await _page.close().catch(() => {});
  } catch { /* уже закрыта */ }
  // Счётчик: после команды своих вкладок быть не должно. Если что-то
  // осталось (упавший запуск) — добиваем и пишем об этом в tabs.jsonl.
  try {
    const ctx = _browser && _browser.contexts()[0];
    if (ctx) {
      const left = await ownTabs(ctx);
      for (const p of left) await p.close().catch(() => {});
      if (left.length) await sleep(300);
      const again = ctx.pages().length ? await ownTabs(ctx) : [];
      tabsLog('cleanup', {
        closedLeftover: left.length,
        ownLeft: again.length,
        total: ctx.pages().length,
        ...(again.length ? { warn: 'СВОИ ВКЛАДКИ ОСТАЛИСЬ' } : {}),
      });
    }
  } catch { /* контекст уже мог умереть */ }
  // Отключаемся от CDP, но процесс Chromium оставляем жить.
  try { if (_browser) await _browser.close().catch(() => {}); } catch { /* уже отключён */ }
  _page = null; _browser = null;
}

module.exports = {
  getPage: page,
  runJS, runFile, json, jsonFile, go, autoScroll,
  stopServer: stop, start, stop, serverAlive, sleep, showTab, hideTab,
  idleMs, markUse, cdpAlive, domIsVisible, cleanup,
  ownTabs, tabsLog,
};
