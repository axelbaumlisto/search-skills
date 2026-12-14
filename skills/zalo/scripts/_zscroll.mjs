import { chromium } from 'playwright';
const CDP = 'http://127.0.0.1:9445';
const b = await chromium.connectOverCDP(CDP);
const ctx = b.contexts()[0];
const page = ctx.pages().find(p => p.url().includes('chat.zalo.me'));
if (!page) { console.log('нет вкладки zalo'); process.exit(1); }
await page.bringToFront();

// сколько аккаунт
const me = await page.evaluate(() => {
  const el = document.querySelector('.user-info, .sidebar-header .name, .profile-name');
  return el ? el.innerText.trim() : '(не нашёл)';
});
console.log('аккаунт:', me);

// скроллим список диалогов до упора
const seen = new Map();
for (let i = 0; i < 12; i++) {
  const rows = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('#conversationList .conv-item').forEach(d => {
      const t = (d.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
      if (t[0]) out.push({ name: t[0], rest: t.slice(1).join(' · ') });
    });
    return out;
  });
  rows.forEach(r => seen.set(r.name + '|' + r.rest, r));
  const n0 = await page.evaluate(() => document.querySelectorAll('#conversationList .conv-item').length);
  await page.evaluate(() => {
    const l = document.querySelector('#conversationList');
    if (l) l.scrollTop = l.scrollHeight;
  });
  await page.waitForTimeout(1200);
  const n1 = await page.evaluate(() => document.querySelectorAll('#conversationList .conv-item').length);
  if (n1 === n0 && i > 2) break;
}
console.log('всего диалогов после прокрутки:', seen.size);
[...seen.values()].forEach((r, i) => console.log(`${String(i+1).padStart(2)}. ${r.name} :: ${r.rest.slice(0,70)}`));
await b.close();
