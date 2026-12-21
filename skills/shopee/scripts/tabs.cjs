#!/usr/bin/env node
/* Счётчик своих вкладок — проверка, что они не плодятся.

   Каждая команда lazada/shopee пишет в ~/.cache/search-skills/tabs.jsonl:
     {"ev":"open","ownBefore":0,"closedExtra":0,"total":2}   — открытие рабочей вкладки
     {"ev":"cleanup","closedLeftover":0,"ownLeft":0,"total":2} — после уборки
   Здесь же — живой подсчёт по CDP прямо сейчас: свои (с меткой) и чужие
   (вкладки владельца). Свои вкладки не открываются: только connectOverCDP.

   Запуск:  node tabs.cjs [--log N]        (по умолчанию последние 10 записей)
*/
const fs = require('fs');
const os = require('os');
const path = require('path');

const STATE_DIR = path.join(os.homedir(), '.cache', 'search-skills');
const LOG = path.join(STATE_DIR, 'tabs.jsonl');
const OWN_MARK = 'shopee-container-1';
const PORT = Number(process.env.SHOPEE_CDP_PORT || 9360);

(async () => {
  const args = process.argv.slice(2);
  const li = args.indexOf('--log');
  const nLog = li > -1 ? Number(args[li + 1] || 10) : 10;

  // живой подсчёт по CDP (без открытия своих вкладок)
  try {
    const { chromium } = require('playwright');
    const br = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 5000 });
    const ctx = br.contexts()[0];
    const pages = ctx ? ctx.pages() : [];
    const own = [], foreign = [];
    for (const pg of pages) {
      const isOwn = await pg
        .evaluate((m) => window.__marketContainerTab === m || window.name === m, OWN_MARK)
        .catch(() => false);
      const url = await pg.evaluate(() => location.href).catch(() => '?');
      (isOwn ? own : foreign).push(url);
    }
    console.log(`сейчас в браузере: своих ${own.length}, чужих ${foreign.length}, всего ${pages.length}`);
    for (const u of own) console.log(`  своя:   ${u.slice(0, 90)}`);
    for (const u of foreign) console.log(`  чужая:  ${u.slice(0, 90)}`);
    await br.close().catch(() => {});
  } catch (e) {
    console.log(`живой подсчёт не вышел: ${String(e.message || e).slice(0, 120)}`);
  }

  // история
  if (fs.existsSync(LOG)) {
    const lines = fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean);
    console.log(`\nпоследние записи счётчика (${path.basename(LOG)}):`);
    for (const l of lines.slice(-nLog)) {
      try {
        const j = JSON.parse(l);
        const tail = j.ev === 'cleanup'
          ? `ownLeft=${j.ownLeft} closedLeftover=${j.closedLeftover} total=${j.total}${j.warn ? ' ' + j.warn : ''}`
          : `ownBefore=${j.ownBefore} closedExtra=${j.closedExtra} total=${j.total}`;
        console.log(`  ${j.t}  ${j.ev}  ${tail}`);
      } catch { /* битая строка */ }
    }
  } else {
    console.log('\nжурнала tabs.jsonl ещё нет — он появится после первой команды lazada/shopee');
  }
})();
