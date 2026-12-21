---
name: lazada-search
description: Read the purchase history of a Lazada Thailand (lazada.co.th) or Lazada Vietnam (lazada.vn) account, search the catalogue, and manage that account's cart — what was ordered, from which shop, for how much, in which state, plus live prices, sold counts, review counts, and adding or removing cart items. Use when the user asks whether they bought something before, wants the price of a past purchase, needs to recall a shop, checks unfinished orders, wants current Thai prices, or wants something put in the cart — "did I buy", "what did I order", "how much did I pay for", "search lazada", "add to cart", "what is in my cart".
---

# Lazada TH + VN: orders + catalogue search + cart

Reads from the live, logged-in Chrome. It shares Shopee's hardened bridge: if the
owner closed the dedicated background window, one command recreates exactly one window
in the configured profile and restores focus. Failed recreation is explicit, not a later
misleading `ERR 9001`; no owner tab is ever reused.

**Страна — переменной, не копией скилла.** `LAZADA_REGION=th` (по умолчанию) `| vn`
выбирает хост, валюту и надписи интерфейса из таблицы `REGIONS` в `lazada.cjs`.
Готовая обёртка для Вьетнама — `scripts/lazada-vn.sh` (одна строка, тот же код).

```bash
scripts/lazada.sh search "jo monitor"        # Таиланд, ฿
scripts/lazada-vn.sh search "vợt bắt muỗi"   # Вьетнам, ₫
LAZADA_REGION=vn scripts/lazada.sh orders    # то же самое руками
```

Что отличается между странами и уже учтено:

- цена стоит по разные стороны: `฿168.00` против `168.000 ₫`;
- разделители другие: у бата точка — копейки, у донга точка — тысячи,
  поэтому `Number('184.536')` для VN дал бы 184 вместо 184536; парсер числа
  свой на страну;
- «N sold» ↔ `N Đã bán`, «Total» ↔ `Tổng cộng`, `(N ITEMS)` ↔ `(N sản phẩm)`;
- кнопка корзины: `Add to Cart` ↔ `Thêm vào giỏ hàng`, подтверждение удаления
  `REMOVE` ↔ `XÓA`. Совпадение по **точному** тексту: во вьетнамском «Mua ngay»
  (купить сразу) стоит рядом, и поиск по подстроке оформит заказ вместо корзины.
- **`el.click()` не работает на React** (Lazada и Shopee): синтетический клик
  несёт `isTrusted=false`, обработчики его игнорируют — чекбокс не отмечается,
  корзина не растёт. Обход — helper `realClickInDoc(el)` в `lazada.cjs`:
  полный набор событий `pointerdown → mousedown → pointerup → mouseup → click`
  с реальными координатами элемента, все `bubbles: true`. Проверено
  03.10.2026 на корзине `cart.lazada.vn` — через него отмечались 4 позиции
  и нажимался CONFIRM CART.

Сессии у стран независимые: логин на `lazada.co.th` не даёт доступа к
`my.lazada.vn` — заказы отдадут редирект на `login-signup`. Владелец логинится
один раз руками (во Вьетнаме — кнопкой «Login with Google»), дальше кука живёт
в профиле Chrome.

**Браузер в контейнере кликера.** `SHOPEE_BROWSER=container` — свой headless
Chromium внутри `clicker-test` (профиль на volume `/config/market-profile`,
CDP наружу портом 9350 через host-сеть). Фокус не берёт, от блокировки экрана
мака не зависит, гасится сам после простоя (`shopee/scripts/container-browser.sh`).
Проверено на Lazada TH: поиск отдаёт 40 позиций, кнопка и карточки читаются.
У Shopee с новым профилем первый запрос упирается в `/verify/traffic/error`:
куки из `shopee_th.cookies.txt` заливаются, но профиль их подхватывает только
после перезапуска браузера — либо владелец входит один раз через GUI порта 3010.

**Поиск — без Chrome владельца.** Основной путь теперь `SHOPEE_BROWSER=container
lazada.sh search …` — браузер в контейнере `market-browser`, там же живёт
залогиненный профиль (вход руками через GUI :3011, см. shopee/SKILL.md).
Запасной путь — `SHOPEE_BROWSER=remote` (браузер на сервере). Тот же
переключатель, что у shopee: `shopee/scripts/browser.cjs`.
Поиску вход не нужен, а локальный мост при каждом создании окна выдёргивает Chrome
вперёд примерно на секунду — замерено 20.11.2026, обратная передача фокуса это не
лечит, особенно когда владелец сам сидит в Chrome. Локальный мост оставлять для
`orders` / `cart` / `add`, где нужна его сессия. Карточку товара читать через
`browser-scout/scripts/browse.sh <url> --html --chars 3000000`: размеры лежат в JSON
страницы (`"desc"`, `"highlights"`) и в картинках описания, в видимом тексте их нет.

**Профиль для моста.** Мост, общий с `shopee`, открывает своё окно через
`open -g -na --profile-directory <путь из shopee/scripts/profile.dir>` —
не в «последнем активном» профиле. Путь задаётся один раз в shopee-скилле,
lazada его переиспользует. Менять вручную не нужно; если окно моста всё же
всплыло в чужом профиле и сессии нет — значит файл `profile.dir` пуст
(пересоздать: `echo "$HOME/Library/Application Support/Google/Chrome/Default"
> shopee/scripts/profile.dir` с путём нужного профиля).

## Commands

```bash
S=~/.pi/agent/skills/lazada-search/scripts

$S/lazada.sh orders                              # whole history as a table
$S/lazada.sh orders --query "monitor jo"         # filter by words (OR logic)
$S/lazada.sh orders --pages 2                    # fewer requests, faster
$S/lazada.sh orders --tab TO_SHIP                # ALL TO_PAY TO_SHIP TO_RECEIVE TO_REVIEW
$S/lazada.sh orders --json                       # machine-readable
$S/lazada.sh search "portable monitor touch"     # catalogue search
$S/lazada.sh add "<url>" --match "assam black tea"  # слова для поиска (если в ссылке нет слага)
$S/lazada.sh cart                                # what is in the cart
$S/lazada.sh add "<url or pdp-id>" --qty 2       # put an item in the cart
$S/lazada.sh cart --remove 2                     # drop line 2
$S/lazada.sh cart --remove "printer"             # or drop by words in the title
```

Words in `--query` are split on spaces or a vertical bar and matched with OR logic
against title, shop and variation. Case and script do not matter; Thai works.

## Output

Orders: `orderId`, `title`, `variation`, `price`, `qty`, `status`, `delivery`, `shop`,
`shopLink`, `url` per order line.

Search: `name`, `price`, `sold`, `reviews`, `inch`, `res`, `nit`, `touch`, `city`, `url`.

Measured on a real account: a history of ~850 order lines comes back in 8 requests,
about a minute.

## How it works, and why

The orders page itself posts to `/customer/api/sync/order-list` with a body of
`{ultronVersion:"2.0"}`. The same endpoint accepts `page` and `pageSize`, and with
`pageSize=100` a long history takes under ten requests.

**Scraping the DOM is the wrong tool here**: the list can run to dozens of pages
behind Next-UI pagination, which means a click and a re-parse per page.

**Do not guess the parameter names.** `pageNum`, `currentPage` and `pageIndex` are
silently ignored: the response is `success:true` and always the first page. The real
names live in `linkage.common.queryParams` of that same response — gzip+base64 behind
a `^^$$<md5>{$_$}` prefix, wrapping a `QueryBuyerOrderListRequest` with `tab`, `page`,
`pageSize` and `chosenTimeLimit`.

**The async endpoint `/customer/api/async/order-list` is not needed.** It wants a full
Ultron payload with per-component signatures; sync with `page` does the same job.

## Cart, and what bites there

`add` takes a full URL, a `pdp-i123...` slug or a bare id. Всё через интерфейс:
поиск в поле `#q` (запрос — слаг ссылки или `--match`), клик по карточке с этим id,
потом `qty - 1` раз степпер, кнопка и проверка тоста `Added to cart successfully`.

**Прямые адреса запрещены (правило владельца, 21.12.2026).** Никаких
`location.assign('catalog/?q=...')` / перехода по `pdp-i…` — только поле поиска,
карточки, кнопки и ссылки в шапке. Отсюда следствия:
- `--sort` (priceasc/pricedesc/pop) больше НЕ работает: сортировка была параметром URL;
- `orders` открывается кликом по `My Orders` в шапке, корзина — по значку `.lzd-nav-cart`;
- единственный `goto` — на главную `https://www.lazada.vn/`, когда вкладка на about:blank.

**Page JS cannot see Node functions.** `realClickInDoc` lives in `lazada.cjs`; every
`runJS` that clicks must carry its source (`CLICK_SRC`). Without it the page throws
`ReferenceError`, `runJS` returns `null` and the CLI prints `ошибка: (null)`.
The helper fires one `click` event only — an extra `el.click()` put every item in the
cart twice (fixed 2026-10-08).

**Press the button by its text, not its class.** `Add to Cart` carries
`add-to-cart-buy-now-btn`, while the neighbouring `Buy Now` carries `add-to-cart`.
A class-prefix selector therefore starts a checkout instead of filling the cart.

**The add request cannot be intercepted.** Hooks on `fetch` and `XMLHttpRequest`
catch nothing on click, so the toast is the only available confirmation.

**The first `input` in a cart row is the select checkbox** with value `on`, not the
quantity. The number lives in `.next-number-picker input`; reading the first input
reports every line as `x1`.

**Shop names come from the group, not the page.** Each `.checkout-shop-outer` holds
one shop title; taking the first `[class*=shop-title]` on the page stamps every line
with the same shop.

**Removal always asks.** The trash icon opens a `Remove from cart` modal with
`REMOVE` and `CANCEL`; without that second click the line stays.

## Gotchas

**Order status lives on the shop component, not the line.** A line only carries
`delivery.status = "success"`, which reads the same for delivered and cancelled orders.
The human-readable `Delivered`/`Cancelled` comes from the `orderShop` component, keyed
by `shopGroupKey` matching the line's `groupId`.

**`pageSize` counts orders, not lines.** A hundred orders arrive as ~126 lines, so the
end of the list is detected by "no new lines", not by page size. `pageSize=200` still
returns about the same count — the ceiling is around a hundred.

**Never escape the vertical bar in a query.** Escaped, `touch|screen` is matched as one
literal string and finds nothing.

**There is no star rating in the card text.** `(89)` is the number of ratings; the stars
are drawn as icons. A naive regex reports "5.6 stars", which is really the 15.6" size.

**No mtop SDK on the page** — `window.lib.mtop` is absent, so signed requests to
`acs-m.lazada.co.th` cannot be assembled from the console.

**Catalogue search renders 40 cards at once** and, unlike Shopee TH, does not depend on
the browser window being visible.

## Requirements

Chrome running and logged in to `lazada.co.th`, ChromeBridge.app in place, and
"View -> Developer -> Allow JavaScript from Apple Events" enabled in Chrome. The bridge
is shared with the `shopee` skill: `bridge.cjs` is not copied, it is required from there.
