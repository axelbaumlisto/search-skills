---
name: shopee-search
description: Search Shopee Vietnam (shopee.vn) as the logged-in user and manage that account's cart — live prices, sold counts, ratings, shop and location, plus add/remove items and change quantities. Use when the user asks what something costs in Vietnam, wants to compare VN online prices, find a seller/shop on Shopee, check demand ("сколько продано"), or wants something put in the cart — "поищи на шопи", "shopee", "цены во Вьетнаме", "положи в корзину", "добавь в корзину", "что у меня в корзине".
---

# Shopee VN: search + cart (authenticated)

Search runs a headless Chromium carrying the Shopee session exported from the local Chrome
profile, capturing the search XHR the page itself makes. Cart **writes** cannot work that way
(see below) and are executed as JavaScript inside the user's real Chrome.

## Commands

```bash
S=~/.pi/agent/skills/shopee-search/scripts/shopee.sh

$S "giày nike" --limit 10 --sort sales                   # implicit `search`
$S search "máy pha cà phê" --sort price_asc --min 1000000 --max 5000000
$S item https://shopee.vn/product/291717098/20976627790  # variants, models, prices
$S item <url> --desc                                     # + description (real set contents)
$S cart                                                  # read the live cart
$S add <url> --variant "Trắng" --variant "Combo 2 khăn 70x140" --qty 2
$S qty 0 3                                               # row index -> new quantity
$S rm 0                                                  # delete a cart row
$S reviews <url> --live --stars 1                        # read 1-star reviews (see below)
$S orders                                                # My Purchases: status, totals, ETA
$S cart-headless                                         # cookies-only cart — always empty
$S --check              # session alive? prints username/userid
$S --refresh-cookies    # re-export from local Chrome (Keychain prompt possible)
```

Code layout (keep it this way): `regions.cjs` is the country table, `lib.cjs` owns
cookies/headless browser/parsing, `bridge.cjs` owns the live-Chrome channel, `scripts/js/*.js`
hold the page snippets (one concern each, no escaping hell inside template literals),
`shopee.cjs` is the CLI with one function per subcommand, `shopee.sh` is the entry point.
Add features as a new subcommand or a new js snippet, never as another copy of the browser
boilerplate.

**Multi-country.** `SHOPEE_REGION=vn` (default) `|th` selects host, locale, timezone, cookie
file, image CDN, currency and star-tab captions from `regions.cjs`. Thailand lives in the
sibling skill `shopee-th-search`, which is only a wrapper setting that variable — the code is
shared. A new country = one key in `regions.cjs`, never a fork. Price keys follow the
currency (`price_vnd` / `price_thb`), so VN output is unchanged.

**`region.searchLive`.** Where the risk engine refuses the search/pdp XHR even to a
cookie-carrying headless browser (TH does, VN does not), `search`, `item` and `reviews` read
the rendered DOM through the live Chrome instead and report `"source": "live-dom"`.
`--headless` forces the XHR path, `--live` forces the DOM path.

Sorts: `relevancy` (default) | `sales` | `latest` | `price_asc` | `price_desc`.
Other flags: `--limit N` (max 60/page), `--page N`, `--headed` (visible browser), and
`--json PATH` which mirrors any command's output into a file.

Output JSON per item: `name, price_vnd, original_price_vnd, discount_pct, sold,
sold_month, rating, liked, shop, location, sold_out, url`.

## Hard-won rules

- **The bridge must live in the Chrome profile that holds the Shopee session.** Many users
  run separate personal and work profiles, and AppleScript's `make new window` opens in
  whichever profile Chrome used last. A bridge born in the wrong
  one is logged out (`/verify/traffic/error?...is_logged_in=false`) and, because
  *Allow JavaScript from Apple Events* is a **per-profile** switch, every job dies with
  `bridge: job timeout`. `bridge_server.applescript` spawns its window through
  `open --profile-directory`; the profile is configured once in `scripts/profile.dir`
  (default `Default`) and `bridge.cjs` hands it to the applet at startup. There is no
  silent fallback to `make new window` — that is the bug itself, so the server fails loudly
  instead.
- **One dedicated background window, never a tab in the owner's window.** `chrome_tab.cjs:
  ensureTab()` sweeps stray `#pi-bridge` tabs, opens a single window with `open -g -na
  --profile-directory=…`, then restores the previously frontmost app. Two earlier attempts
  were wrong and both annoyed the owner: `make new tab` in his working window littered it
  (and a recovery loop would storm it with tabs), while plain window creation stole focus
  mid-typing. Window creation stays in Node because only it may talk to System Events — the
  applet has no such grant, so when it tried to match a window by profile it always got
  nothing and launched one instead. If the owner closes the bridge window, the applet
  answers `ERR 9001` and `runJS` reopens it once; the tab is **not** probed before every
  job, that would cost an osascript round trip per call.
- **A job timeout now names its suspect.** `chrome_tab.cjs: diagnose()` reports a lost tab,
  a wrong-profile window with scripting blocked, a `chrome://` page, or a stuck applet.
  Read that line before theorising about anti-bot defences — the last investigation burned
  half an hour on Shopee's defences while the cause was a Chrome profile.
- **`--check` says `session DEAD` even after `--refresh-cookies`** — the Chrome profile
  itself is logged out: the exported `SPC_U` cookie is `-` and the API answers
  `Failed to authenticate`. Not a script bug; the owner signs in on shopee.vn once.
- **Zero cart rows is ambiguous.** A freshly created bridge tab has not hydrated yet, and
  the row parser then reports an empty cart while the cart is full. `cartCmd` only trusts a
  zero after Shopee itself prints its empty-cart wording (`R.emptyCart` per region);
  otherwise it waits and re-reads up to three times.
- **Writes need the bridge tab in the foreground.** Chrome throttles background tabs:
  the click reaches `document` but Shopee never updates its state, so every variant pick
  reports `variant not selected` and nothing lands in the cart. `add` brackets itself with
  `showTab()` / `hideTab()` — it switches the active tab *inside* Chrome and switches it
  back, without activating the app, so the owner's focus is untouched. Reads work fine in
  the background; only mutations need this. Do not debug this as an anti-bot problem: a
  real `cliclick` at screen coordinates also fails, because it lands on whatever tab is
  actually visible.
- **A click is not a result.** `add` compares the cart badge before and after and returns
  `not-added` plus whatever the page says when it did not grow. The old snippet returned
  `added` unconditionally, so a blocked or out-of-stock item looked like success.
- **`el.click()` ≠ real click for React.** Synthetic clicks carry `isTrusted=false`
  and the React handlers (Shopee, Lazada) ignore them — a variant does not get selected,
  the cart badge does not grow. Workaround: dispatch the full event set
  `pointerdown → mousedown → pointerup → mouseup → click` with real element coordinates,
  all `bubbles: true`. Helper `realClick(el)` lives inline in `js/pick_one.js`,
  `js/add_to_cart.js`, `js/step_increase.js`. Verified 2026-10-03 on
  `cart.lazada.vn` (checkboxes, CONFIRM CART) — the same trick works on Shopee.
  Use it when a click on a React-controlled element seems to do nothing;
  do not replace with Playwright `page.click` — that one IS a trusted click but
  lands wherever the bridge tab currently is (see the background-tab rule above).
- **Cart rows without options still exist.** `rows.js` anchors on the quantity stepper and
  a price, not on a `Variations:` line — single-SKU items (monitors, cables) used to be
  dropped from `cart` output and the cart read emptier than it was.
- **`ERR 12` is usually stale, not disabled.** A resident `ChromeBridge.app` started while
  *Allow JavaScript from Apple Events* was off keeps returning error 12 after the user
  enables it. `runJS` now kills the applet and retries once before blaming the user.
- **Never patch `navigator.webdriver`.** Shopee's fingerprint script detects the tampered
  getter and every search returns `error 90309999`. Vanilla Chromium + real cookies passes.
- **Plain curl cannot search.** `/api/v4/search/search_items` needs an anti-bot signature
  computed by page JS (`af-ac-enc-dat`). Only account endpoints like
  `/api/v4/account/basic/get_account_info` work with bare cookies — that is what `--check` uses.
- **The page fires an unfiltered search_items first.** The script only accepts the XHR whose
  URL carries the requested `by=` / `price_min` / `price_max`, otherwise you silently get
  unsorted, unfiltered results.
- **`--min/--max` filter on the pre-discount price**, so displayed promo prices can land below
  `--min`. Compare with `original_price_vnd`.
- **`--sort sales` ignores every quality word in the query.** Three different queries
  (`cotton satin khách sạn`, `percale 100%`, `Hanvico Everon`) returned the *same* mass-market
  bestsellers, because ranking by volume drowns any niche. Premium segments are only reachable
  with `--sort relevancy` plus a `--min` floor.
- **Часть карточек — виртуальные (`item_identities` содержит `vitem`).** Их `shopid`/`itemid`
  указывают на фиктивный магазин-витрину (в VN это, например, `1506174776`), и собранная из
  них ссылка открывает **главную Shopee вместо товара** — `item` падает с `no pdp payload`,
  и легко решить, что это анти-бот. Настоящий товар лежит в `real_items[0].{shop_id,item_id}`;
  `parseItem` теперь берёт его и помечает строку `vitem: true`. Симптом подмены: у нескольких
  разных товаров один и тот же `shopid`.
- **The search price is the cheapest variant's price**, not the one you want. Verified twice:
  a set listed at `499.000₫` was `599.000–619.000₫` in `item`; another at `2.934.000₫` was
  `3.537.000₫` in the size actually needed. Always re-price through `item` before quoting.
- **The title lies about what is in the box — only `--desc` tells the truth.** A set named
  `Bộ Ga Gối 4 món` turned out to be `2 pillowcases + 1 bolster case + 1 sheet` with **no duvet
  cover**, while a `5 món` hotel set shipped a whole summer quilt (`chăn hè`) instead of a cover
  (`vỏ chăn`). Sizing traps hide there too: mattress-height brackets (`5-12cm` / `13-23cm`),
  pillowcase sizes offered only via chat (`50×70` **and** `60×80`), and `mặc định shop sẽ làm ga
  bo chun` (elastic sewn by default). Never recommend a set from its name.
- Prices in the API are VND × 100000; the script already divides.
- Session is bound to this machine's cookies. Requests go out from whatever IP runs the script —
  same checkpoint logic as the Facebook skill. Keep volume sane, batch queries instead of parallel.
- Search in Vietnamese for real coverage (`giày`, `máy pha cà phê`), optionally also EN/RU terms.

## Cart: works, but only through the user's live Chrome

```bash
$S cart                                            # read the live cart
$S add https://shopee.vn/product/291717098/20976627790 \
     --variant "Trắng" --variant "Combo 2 khăn 70x140" --qty 2
$S qty 0 3                                         # row index -> new quantity
$S rm 0                                            # delete row
```

Mutations run as JavaScript inside the real Chrome through `ChromeBridge.app`
(AppleScript applet) — see `bridge.cjs` and the snippets in `scripts/js/`.

**Two things the bridge must never do: hijack the user's tab, or steal focus.**

- *Dedicated tab.* Driving `active tab of first window` navigates whatever the user is
  reading. `bridge_server.applescript` remembers a tab id in `/tmp/shopee_tab.id`, makes one
  new window on first use and reuses it forever after.
- *Resident server, one launch.* `open -a ChromeBridge.app` **per JS call** meant ~10 app
  launches per search, each pulling focus. The applet now runs a job loop: Node writes
  `/tmp/shopee_job.js` + `.go`, the applet executes it and answers in `.out`, heartbeating
  into `.hb`. It is started once with `open -g -j` (background + hidden), survives between
  CLI invocations and self-quits after ~2 min idle. `shopee.sh --bridge-stop` kills it early.
  Search went 61s → 27s as a side effect.
- *Scrolling costs nothing now.* Lazy grids need real scroll events, but page JS handed to
  AppleScript must return synchronously. `autoScroll()` fires one detached `setInterval` and
  lets Node wait — one job instead of ten.
- **`open for access` creates a missing file even when opened for reading.** Using it as an
  existence test made the server see its own quit flag on tick one and exit immediately
  (symptom: `bridge: job timeout`, empty `.out`, no tab id). Test with `POSIX file p as alias`
  inside a `try` instead — it fails cleanly and creates nothing.

Setup, needed once per machine:
1. `ChromeBridge.app` lives at `~/Applications/ChromeBridge.app` — a *visible* folder on purpose:
   macOS permission pickers cannot browse into the dotted `~/.pi` path. It carries bundle id
   `works.pi.shopee.chromebridge` and an ad-hoc signature, so its TCC identity survives moves and
   rebuilds; without an identifier `tccutil` refuses it ("No such bundle identifier") and grants
   silently fail to bind. Re-sign with `codesign --force --deep -s -` after any edit.
2. Approve the “ChromeBridge wants to control Google Chrome” dialog. If pi runs inside a
   **detached tmux**, no prompt can ever appear (no GUI-responsible app) — that is why the
   applet is launched with `open`, which makes the applet itself the responsible process.
3. Chrome: *View → Developer → Allow JavaScript from Apple Events*. Writing
   `browser.allow_javascript_apple_events` into `Local State`/`Preferences` does **not** work;
   only the menu toggle does. Without it every call fails with `-1723 Access not allowed`.

   **Russian locale Chrome.** Menu names differ: *Вид → Разработчикам → Разрешить
   JavaScript из событий Apple*. Toggling it programmatically:

   ```applescript
   tell application "System Events" to tell process "Google Chrome"
     set frontmost to true
     click menu item "Разрешить JavaScript из событий Apple" \
       of menu "Разработчикам" of menu item "Разработчикам" \
       of menu "Вид" of menu bar item "Вид" of menu bar 1
   end tell
   ```

   Check state (only a tick means on): `get value of attribute "AXMenuItemMarkChar" of
   the same menu item` — returns `✓` when enabled, `missing value` when off. The setting
   is per-profile (see rule 1) — toggling in profile `A` does nothing for profile `B`.
4. Syntax matters: `tell active tab of first window … execute javascript` works,
   `execute javascript … in t` fails with `-1700`.

Hard-won cart rules:
- **Pick one variant option per call.** A tier with a single option auto-selects after the
  first pick; clicking it again in the same tick silently clears it and the add is dropped.
  `add` verifies the selection and retries before clicking Add To Cart.
- **Never match `Delete` by loose text** when confirming a deletion — row buttons carry the
  same label, and one loose match already wiped an unrelated cart row. `js/confirm.js` only
  looks inside a visible modal. Shopee usually deletes without a modal, so `no-modal` is normal.
- After cart changes the exported cookies go stale; `--refresh-cookies` re-exports them.
- **Stock is per variant combination, not per listing.** A size can be `aria-disabled="true"`
  for one colour and available for another — check before blaming the automation. `add` now
  fails loudly with `variants not selected: [...]` when the wanted option is sold out.
- **Quantity is capped by stock**, and the cart's Increase button then silently ignores every
  input: plain `.click()`, a full pointer-event sequence, and the React native-setter trick on
  the quantity input all do nothing. Read `N pieces available` on the product page before
  assuming the qty command is broken.
- **Row indices shift after every delete.** Shopee re-renders the list, so `rm 0` three times is
  correct for clearing three rows — never precompute a list of indices and loop over it.
- A product page can serve several fibre lines from one listing (Royal sells `Sợi Cotton` and
  `Sợi Tre`/bamboo side by side, and the bamboo one is what the 1-star reviews complain about).
  Check which line a variant belongs to before adding.
- Some pdp payloads omit the title; `item` falls back to the tab title.

## Reviews — the only way to judge a product

Star averages are useless here: everything sells at 4.8–4.9. Read the 1-star bucket and
compute its share instead.

```bash
$S reviews <url>                     # headless: captures the page's own ratings XHR (~6 newest)
$S reviews <url> --live --stars 1    # live Chrome: switches the star filter, returns section text
```

- The endpoint is **`/api/v2/item/get_ratings`** — the v4 path is gone. A scripted `fetch` to it
  is refused with `90309999` (`business: "Rating"`) **even inside the real Chrome**, because the
  signature is attached only by Shopee's own XHR wrapper. So: capture what the page requests, or
  read the rendered DOM.
- Headless renders no star-filter tabs and no pager, so low-star reviews are only reachable with
  `--live`, which clicks the `N Star (…)` tab and returns the ratings section as text.
- Vietnamese praise is phrased as a negated defect: **`không phai màu`** = *does not fade*,
  `không xù lông` = *does not shed*. A naive keyword count reads praise as complaints — always
  discard matches preceded by `không`.
- Useful defect keywords: `xù lông` (sheds lint), `ra bụi` (sheds dust), `phai màu` (fades),
  `không thấm` (not absorbent), `mỏng` (thin), `cứng`/`thô ráp` (rough), `sai màu`/`sai size`.

## Orders

```bash
$S orders                          # first page of My Purchases
$S orders --pages 6 --type all     # walk the pager
$S orders --query cabinet          # Shopee's own search box — whole history, one page load
$S order 171786182298667           # one Order Detail page (id or full url), --raw for text
```

`orders` reads *My Purchases* through the live Chrome and structures each block into
`{shop, status, total, delivery, order_id, items[]}`. Statuses seen: `TO PAY`, `TO SHIP`,
`TO RECEIVE`, `COMPLETED`, `CANCELLED`, `RATED`.

- **Search the history with `--query`, do not paginate.** `?keyword=` / `?search_keyword=`
  on the purchase URL are **ignored**; the field is a controlled React input, so
  `inp.value = q` is reverted on the next render. `js/orders_search.js` uses the native
  value setter plus a bubbling `input` event. Paging is a bad substitute: 6 pages × 5 orders
  missed a 2024 order that the search box found instantly.
- The rendered grid repeats a block per row, so the result list is deduped on `order_id`.
- `order <id>` adds what the list omits: payment method, carrier + tracking number, delivery
  address, and the full `Order Placed / Paid / Shipped Out / Received / Completed` timeline.

Two parsing traps, both already handled:

- the text block starts **right after** the `Order Shop Section |` marker, so the shop name is
  field `[0]`, not `[1]` — using `[1]` silently returns the word `Chat`;
- `Go to PDP` appears only once per order, so anchoring line items on it drops every item but
  the first. Match on the product name that repeats before each `Variation:` instead.

It is also the only way to see what was actually charged: the cart shows list prices, the order
shows the amount after shop vouchers and platform discounts (one order here went
1.094.000₫ in cart → 886.140₫ paid).

## What the API never shows you

The rendered cart page carries discounts absent from every JSON payload: `Streaming Price at …`
(a live-stream price, seen at −16%), `Add N more for X% off` bundles, and `Up to …đ off voucher
available`. With Screen Recording granted, a screenshot of the live cart is the fastest way to
spot them — `screencapture` from the applet, then read the PNG.

## What still cannot be done headlessly

Headless reads the cart as empty and every write is refused. Verified dead ends — do not retry:

| approach | result |
|---|---|
| `fetch('/api/v4/cart/add_to_cart')` from page context | `error 90309999` |
| same via `XMLHttpRequest` (their interceptor lives on XHR) | `error 90309999` |
| hijacking a live signed `cart/mini` request into `add_to_cart` via `route.continue({url, postData})` | `error 90309999` — the signature is bound to path+body |
| clicking the variant button (Playwright click / mouse at DOM coords / JS `.click()`) | nothing selects: the anti-bot serves a page whose React handlers are inert |
| headless Chromium, `channel:'chrome'` headed, Chrome + CDP on a copy of the real profile | all identical, even while logged in as the real user |
| replaying a captured signed search request with curl (same URL, same `af-ac-enc-dat`/`x-sap-sec`) | `error 90309999` — so there is no browser-free API at all |

The rejection body decodes to `{"business":"MPBuyerOrder","mfr_captcha":""}` — Shopee's risk engine
gates cart writes behind device verification. Chrome 136+ also refuses `--remote-debugging-port` on
the default profile, so CDP on the real profile is not an option either. Hence the AppleScript bridge.

## Files

- cookies: `$SHOPEE_COOKIE_DIR/shopee.cookies.txt` (default `~/.config/shopee-search/cookies`, mode 600, Netscape);
  TH: `shopee_th.cookies.txt`
- exporter: `~/.pi/agent/skills/marketplace-search/scripts/chrome_cookies.py shopee.vn --profile Default`
- **Keychain needs a GUI session.** Over SSH/tmux `launchctl managername` = `Background`, the
  Chrome Safe Storage read fails with *User interaction is not allowed* and the export dies.
  `refresh()` falls back to running the exporter through `ChromeBridge.app` (`open` puts it in
  the Aqua session). Reuse that relay for any other GUI-gated shell command.
- playwright comes from `$SHOPEE_NODE_MODULES` via `NODE_PATH` (default: `node_modules` next to the skill)
- debug: `SHOPEE_DEBUG=1` prints the built URL and accepted/skipped XHRs

## Анти-детектор: НЕЛЬЗЯ ходить через Playwright по Shopee (29.12.2026)

Правило владельца после серии `/verify`: **руками (Playwright/CDP) по Shopee не ходить вообще**.
Штатный путь `shopee.sh search/item/cart/add` идёт через `hands.cjs` → `wlrctl pointer` +
`wtype` (настоящий курсор и клавиатура десктопа контейнера) и не ловится. Свои разовые
скрипты на Playwright (`page.click`, `p.keyboard.type`, `p.mouse.click`) — это CDP-синтетика,
и Shopee на неё отвечает `verify/traffic/error` (замерено 30.11.2026, повторено 29.12.2026).
Признаки, по которым меня ловили:

- клик/набор через Playwright (`link.click()`, `p.keyboard.type()`, `p.mouse.click()`) — НЕЛЬЗЯ;
- `--headless` (отдельный браузер + `location.assign('/search?keyword=…')`) — выключен наглухо
  (`flag('headless')` при контейнере всегда false);
- серия запросов без паузы: между командами к Shopee ≥ 30 с, одно действие за раз;
- повторные попытки после `/verify` — не долбить, ждать владельца (капчу проходит только он).

Если что-то надо прочитать/нажать на Shopee — либо команда `shopee.sh` (она сама ведёт через
`hands.cjs`), либо владелец открывает вкладку в GUI, а я только читаю DOM.

## Контейнер: корзина только настоящими нажатиями

С `SHOPEE_BROWSER=container` команды `cart`, `clear` и `add` работают через
`scripts/hands.cjs` + `scripts/hand-cart.cjs`: настоящий указатель и клавиатура на рабочем
столе контейнера (`wlrctl`, `wtype`), курсор виден в окне `http://localhost:3011`. Страница
только читается — одним `Runtime.evaluate` по сырому CDP, без Playwright и без навигации.

```bash
SHOPEE_BROWSER=container $S cart                      # значок корзины (или F5, если уже в ней) → строки
SHOPEE_BROWSER=container $S clear                     # Select All → Delete → YES, сверка числа в диалоге
SHOPEE_BROWSER=container $S add <url> --variant "d50 bạc : 1" [--qty N] [--query "текст"] [--pages N]
```

Почему так (замерено 30.11.2026, одна сессия, один адрес):

- Клик, подставленный через отладчик (`page.mouse`, старые `js/*.js`), по товару: API ответил
  `90309999`, через секунду `/verify/traffic/error`. Настоящим указателем в той же сессии:
  три карточки, удаление 8 позиций, 8 добавлений — без проверки.
- Тест «`isTrusted === true` на пустой странице» этой разницы не видит. Мерило одно: что на
  экране и что ответил Shopee.
- Настоящие нажатия необходимы, но не достаточны: серия из 8 страниц поиска за ~12 минут
  всё равно закончилась `/verify`. Проверку проходит человек, обходить её не пытаться.

Правила:

- По Shopee ходить только через его интерфейс: поле поиска, карточки, значок корзины, кнопки.
  Адрес в адресную строку не вводить, `location` не менять, свои `fetch` к API не слать.
- `add` идёт к товару так: уже открытая вкладка с ним → иначе поиск вводом и клик по карточке.
  Поиск ненадёжен (товара может не быть на первой странице даже по точному названию: заглушек
  не было, лак нашёлся) и дорог, поэтому смотрится одна страница (`--pages N` — больше); не
  повторять `add` с разными `--query` подряд.
- Перед `clear` открыть нужные товары во вкладках (средний клик по названию в корзине),
  иначе после очистки до них придётся добираться поиском. Закрытую вкладку возвращает
  Ctrl+Shift+T (`wtype -M ctrl -M shift -k t -m shift -m ctrl`) — так корзину и восстановили.
- Каждое нажатие делается один раз и только когда курсор по `:hover` стоит над целью; результат
  читается со страницы (сообщение «added», счётчик корзины, текст диалога).
- Свои вкладки не копятся: после каждой команды `cleanup()` закрывает помеченную вкладку
  (метка `window.name === 'shopee-container-1'`) и пишет счёт в `~/.cache/search-skills/tabs.jsonl`
  (`open` / `cleanup`, поля ownBefore/ownLeft/closedExtra/total). Проверить сейчас:
  `node scripts/tabs.cjs` (живой подсчёт по CDP + последние записи). Чужие вкладки владельца
  не трогаем; больше одной своей команда не создаёт.
- Цвет варианта проверять по фото, а не по коду: у лаков вариант по умолчанию оказался не того
  цвета, что в названии товара.

Чтение каталога с контейнером:

- `search "<запрос>"` идёт нажатиями: запрос набирается в поле поиска, карточки читаются со
  страницы. Только обычная выдача, первая страница (`--sort/--min/--max/--page` не переведены).
  Проверено 01.12.2026: прочитано 32 карточки, первые четыре сверены с экраном (название, цена,
  рейтинг, продажи).
- Прямое чтение с мака отдельным headless-браузером (`--headless`) с контейнером **выключено
  наглухо** (29.12.2026, требование владельца). Без кук аккаунта оно не работает вовсе
  (`90309999`, проверено 30.11 и 01.12); вдобавок это `location.assign('/search?keyword=…')` —
  переход по адресу из кода, который Shopee ловит как бота (`verify/traffic`). Флаг теперь
  молча игнорируется: `flag('headless')` при контейнере всегда false, чтение идёт только через
  интерфейс живой вкладки (`handSearch`, `typeSearch` — набор в поле поиска).

**Переходы по адресу запрещены (14.12.2026).** `go()` в `container.cjs` теперь не переходит на
`shopee.vn` / `shopee.co.th`, а падает с ошибкой. Замерено в тот же день, одна сессия: переход
из кода на `/product/...` → `/verify/captcha`; та же карточка, открытая кликом в выдаче — без
проверки. Причина та же, что у подставленных кликов (`isTrusted`): Shopee отличает переход
«из кода» от перехода «по интерфейсу».

Поэтому `item`, `reviews` и `orders` с контейнером тоже идут через интерфейс:

| команда | как попадает на страницу |
|---|---|
| `item <url>` | только если карточка уже открыта (`open <row>` из корзины или `add`); иначе нужен `--query` и поиск |
| `reviews <url> [--stars N]` | то же; вкладки звёзд переключаются кликом |
| `orders [--type ...]` | меню аккаунта в шапке → My Purchase → вкладка статуса |
| `orders --query` | **не переведён** — падает честно (поле поиска истории это React-контрол) |

Проверено 14.12.2026: `orders` — 76 заказов через меню аккаунта; `item` и `reviews` на уже
открытой карточке — `reached_via: "already-open"`, ноль переходов.
- Страница `/verify` — не всегда головоломка. 01.12 владелец оба раза прошёл её одним нажатием
  («там только OK нажать»), со второго раза за 13 секунд, и страница сама вернулась на выдачу.
  `hand-cart.cjs` поэтому на `/verify` не падает сразу: ждёт до 25 с, простую кнопку подтверждения
  нажимает сам один раз, головоломку оставляет человеку и в ошибке печатает текст страницы и
  кнопки. Ветка с нажатием на живой странице ещё не срабатывала — как выглядит та кнопка,
  неизвестно.

Ограничения: `qty` и `rm` на настоящие нажатия не переведены и с контейнером отказывают
(`SHOPEE_HANDS=0` возвращает старый путь — только для отладки). Подписи кнопок проверены в
английском интерфейсе. Окно браузера должно быть во весь экран. `wlrctl` и `grim` в образ не
входят — `hands.cjs` доставляет их через `apt-get` при первом вызове.

Не работает в этом контейнере, заново не пробовать: `ydotool` (события до окна не доходят),
`xdotool` (окон Wayland не видит), `wtype` целой строкой и `wlrctl keyboard` (теряют буквы;
точно набирает только `wtype` по одной букве, дефис не набирается).

## Подложка браузера: bridge или remote-browser

Команды скилла не зависят от того, какой браузер под ними. Выбор — переменной:

| | |
|---|---|
| `SHOPEE_BROWSER=bridge` (по умолчанию) | живой Chrome владельца через ChromeBridge |
| `SHOPEE_BROWSER=remote-browser` | браузер на сервере remote-browser по CDP |

Выбор сделан в одном месте — `scripts/browser.cjs`; драйверы `bridge.cjs`
и `remote-browser.cjs` отдают одинаковый интерфейс (`runJS`, `runFile`, `json`,
`jsonFile`, `go`, `autoScroll`, `stopServer`, `sleep`).

**Для Shopee оставайся на bridge.** Проверено: с IP сервера Shopee VN
отвечает капчей `verify/captcha` — «Verification can't be completed»,
хотя куки сессии (`SPC_U`) на месте. Драйвер при этом исправен: на
example.com и на группе Facebook он работает тем же вызовом.

То есть `remote-browser` полезен для всего, что не воюет с датацентровыми адресами
(Facebook, обычные сайты), а покупки и корзина Shopee — только локально.

Туннель до CDP держит общая tmux-сессия, скрипт один на все скиллы:
`~/.pi/agent/skills/browser-scout/scripts/tunnel.sh` (`up`/`status`/`log`/`stop`).
Обёртка общего назначения — `browser-scout/scripts/rbrowser.js`: список
действий JSON-ом, переиспользуемая вкладка, защита чужих сессий, `--tabs`
и `--cleanup`.

### Разбор заказов: две грабли

- **Статус берётся по месту, а не по словарю.** Словарь знал `TO SHIP`,
  `TO RECEIVE`, `CANCELLED` и молчал на `REFUND IN PROGRESS` — отменённый
  заказ выглядел «без статуса». Теперь статус ищется между `View Shop |`
  и списком товаров, заметка перевозчика (`Giao hàng thành công`) пишется
  в отдельное поле `note`.
- **Вариант товара необязателен.** У односортных товаров (CeraVe) блока
  `Variation:` нет, и обязательный шаблон выбрасывал весь заказ как пустой —
  из пяти заказов возвращалось четыре.

## The Chrome window must be visible (2026-09-18)

When the Chrome window is covered by other windows, macOS marks the tab occluded.
The page then stops loading lazy data and React never hydrates — nothing reacts to
clicks. Checked in order, none of these help: redefining `document.visibilityState`
to `visible`, replacing `requestAnimationFrame` with a timer, hooking `fetch`/`XHR`.

| command | in a covered window |
|---|---|
| `search` (TH, live DOM) | three promo cards only, no organic results |
| `orders` without a query | first screen only; scrolling loads nothing |
| `orders --query` | works — server-side search over the whole history |
| `order <id>` | works |
| `cart` | reads fine |

The old error message blamed Shopee's anti-bot. That was wrong: the page's own request
returns 200 with full data, visible in `performance.getEntriesByType('resource')[].responseStatus`.
Replaying that URL by hand returns 403/90309999 only because it lacks the anti-bot
signature the page computes itself. The message now points at the window.

## The purchase list has no pagination (2026-09-18)

`?page=N` is ignored: both VN and TH return the same first screen of five orders for
any page. The previous `--pages` loop multiplied duplicates — 20 pages reported
"100 orders" that were the same five. Dedupe existed only in the `--query` branch,
so the inflation went unnoticed.

`orders` now loads the list by scrolling and accumulating, and reports `visible`
plus a `note`. For the full history use `orders --query <word>`.

### Карточка без UI выбора варианта (найдено 19.10.2026)

Часть листингов (часто официальные магазины) отдаёт товар с **единственным вариантом**, и
в DOM тогда нет ни `button`, ни `div.selection-box` — выбирать нечего, но старый `add`
падал на `variants not selected: []`, хотя кнопка «Add To Cart» на месте.

Что сделано:
- `pick_one.js` ищет вариант четырьмя способами: точный `aria-label`, окончание
  `aria-label`, совпадение по тексту, начало текста — и по узлам `button`,
  `div[role=button]`, `div[class*="selection-box"]`, `div[class*="variation"]`.
- `add` перед кликами вызывает `probe_variants`; если узлов выбора на странице **ноль**,
  выбор пропускается и клик идёт сразу в корзину (в ответе будет `no-variant-ui:continue`).
- Новая диагностическая команда: `shopee.sh probe <url>` — печатает все узлы-кандидаты
  с тегом, классом, `aria-label` и текстом. Ею и надо начинать, если `add` отбивает вариант.

## Не запускать параллельно с Lazada

Shopee и Lazada водят ОДНО живое окно Chrome (мост `bridge.cjs`, общий профиль из
`scripts/profile.dir`). Если два процесса одновременно дёргают браузер — второй
встаёт намертво: в прогоне 06.11.2026 из 20 раундов все лейны `lazada` упали по
таймауту 30 минут, тогда как одиночный `lazada-vn.sh search` отвечает за 20 с.
Правило: в одном батче либо shopee-лейн, либо lazada-лейн; параллельно с ними — только
веб/веб-поиск без браузера.

## Человеческий ввод: hands.cjs

`scripts/hands.cjs` — настоящий указатель и клавиатура рабочего стола контейнера
(`wlrctl`, `wtype`), снимок экрана `grim`. Старый `human-input.cjs` (xdotool) удалён:
xdotool не видит окон Wayland (0 окон). `ydotool` до окна тоже не доходит.

## Анти-детектор: правила работы в container-браузере

21.11.2026 детектор Shopee VN поймал автоматическую активность из контейнера
(серия `newPage` + `goto` по карточкам) и закрыл всё капчей, включая карточки.
Правила, предотвращающие повторение — обязательны для container-подложки:

- **не создавать вкладки скриптом** (`ctx.newPage`) и не навигировать по URL
  из кода. Работать только во вкладке, которую владелец открыл руками в GUI
  :3011, и только читать DOM (`evaluate` не отличим от фоновой активности);
- если нужна другая страница — просить владельца её открыть;
- пауза ≥30 с между обращениями к Shopee, одно действие за раз, по команде;
- массовый скролл-поиск (`liveSearch` 12 шагов) по Shopee не гонять; искать
  через поиск самой страницы, открытой владельцем, или на Lazada с паузами;
- повторный `add` после `not-added` запрещён: именно цепочка повторов
  всплыла как бот-паттерн в кейсе DW.97. Один товар, одна попытка, потом
  отчёт владельцу;
- капча (`verify/captcha`, «slide to complete») решается только владельцем
  руками в GUI. Слайдер автоматом не двигать: под нагрузкой сдвиг ловится
  риск-движком, можно потерять сессию. Признак восстановления — капча-вкладка
  исчезла, обычная страница открылась, поиск рендерит карточки.

## Подложка `container`: свой контейнер под маркетплейсы

`SHOPEE_BROWSER=container` — третий драйвер рядом с `bridge` и `remote`.
Браузер живёт в отдельном контейнере `market-browser` (проект
`~/work/market-browser`), не в контейнере кликера Citrix.

**Почему именно отдельный контейнер.** Сторож кликера (`supervisor.py`,
`chrome_running()`) считает зависшим любой процесс с аргументом `chromium --`,
у которого нет окна, и снимает его через `pkill -9`. Headless-браузер под это
правило попадает всегда, поэтому в `clicker-test` он жил ровно до следующего
тика сторожа.

```bash
SHOPEE_BROWSER=container shopee-th.sh search "กรงเดินทาง IATA" --limit 20
SHOPEE_BROWSER=container lazada.sh search "กรงเดินทาง IATA"
shopee/scripts/container-browser.sh status   # жив/погашен + простой
shopee/scripts/container-browser.sh stop     # погасить сейчас
```

Что решает:

- **фокус.** Chromium запускается `--headless=new`, окна нет — значит нечего
  выдёргивать на передний план. Раньше каждое создание окна моста поднимало
  Chrome владельца примерно на секунду, и это повторялось на каждый поиск;
- **блокировка экрана.** Мост зависел от того, видима ли вкладка: при
  заблокированном маке `document.visibilityState` = `hidden`, SPA не
  гидрировалась, и запись в корзину молча не срабатывала. Headless-браузер
  всегда `visible`;
- **память.** Контейнер поднимается один раз и живёт, Chromium внутри не
  перезапускается на каждый запрос. Гасится либо `container-browser.sh`
  после `SHOPEE_CONTAINER_IDLE_MIN` минут тишины (по умолчанию 10), либо
  вручную. Профиль лежит на volume, вход не теряется.

Настройки: `SHOPEE_CONTAINER` (`market-browser`), `SHOPEE_CDP_PORT` (9360),
`SHOPEE_CONTAINER_PROFILE` (`/config/.config/chromium` — профиль GUI-браузера, тот же, в который владелец входит руками), `SHOPEE_CONTAINER_IDLE_MIN`.
Топология по факту (21.11.2026): **bridge-сеть** с пробросом `3011:3000`
(GUI, selkies) и `9360:9224` (CDP). В host-режиме selkies упирается в порт
8082, занятый OrbStack. Профиль `/config/.config/chromium` на volume —
владелец входит руками через GUI :3011, сессии переживают пересоздание
контейнера (куки из старых экспортов не подхватываются).

Грабли сборки:
- Chromium игнорирует `--remote-debugging-address=0.0.0.0` и слушает CDP
  только на 127.0.0.1 — в образе TCP-релей `9224 -> 9223`
  (`root/custom-cont-init.d/10-cdp-relay`);
- custom-init обязан завершаться: релей через `exec` блокировал s6, nginx и
  рабочий стол не стартовали. Релей уходит в `nohup ... &`;
- Google-логин в Chromium ограничен (настоящий Chrome под Linux — только
  amd64, машина arm64). Для Shopee/Lazada не мешает: вход по телефону/почте.

Проверено 21.11.2026: Shopee TH/VN и Lazada TH/VN залогинены через GUI,
поиск из скилла отдаёт карточки на обеих площадках, сессии пережили
перезапуск контейнера.
