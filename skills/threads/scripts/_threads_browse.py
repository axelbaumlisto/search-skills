#!/usr/bin/env python3
"""Run on the host that owns the logged-in Chrome: read Threads search over CDP.

argv: <query> <top|recent|trends> <limit> [tags]

Threads' official keyword API needs Advanced access (business verification +
screen recording) to return posts other than your own, so the public API is not a
route to other people's posts. This reads the same search page a browser sees,
in the already-authenticated Chrome, and returns posts as JSON.

Third mode, `trends`, opens the explore surface and tallies repeated hashtags
across the feed — that is what a "what is being talked about" pass needs, since
Threads has no dedicated `/trending` endpoint.

Prints JSON: {"ok":true,"query":...,"n":...,"posts":[{author,date,text,url,likes,replies,reposts}]}
"""
import json
import re
import sys
import time

from playwright.sync_api import sync_playwright

CDP = "http://127.0.0.1:9222"
TREND_URL = "https://www.threads.com/search?q={q}&serp_type=default"
# Слова, которые есть в любой карточке и ничего не говорят о теме.
STOP = set("""threads перевести translate this that with from your have will just
дананг вьетнам вьетнаме очень просто тоже этот который чтобы когда если https http www
cà phê quán của những được người mình cho với không một các và là thì này đó anh em""".split())

# Extract post cards. Threads renders each card as a group with role=article-ish
# nesting; the only stable anchors are the /post/ permalinks, so walk up from the
# link until the wrapper is big enough to be a whole card.
JS_POSTS = r"""
(limit) => {
  const JUNK = /^(Перевести|Translate|See translation|Публикация недоступна|Похожие|Показать больше)$/;
  const METRIC = /^(\d[\d.,\s]*)(тыс\.?|K|k|M|Mio)?\.?$/;
  const num = (line) => {
    const m = line.match(METRIC);
    if (!m) return null;
    let v = parseFloat(m[1].replace(/[\s,]/g, ''));
    if (!isFinite(v)) return null;
    if (m[2] && /тыс|K|k/.test(m[2])) v *= 1000;
    if (m[2] && /M|Mio/.test(m[2])) v *= 1000000;
    return Math.round(v);
  };
  const out = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href*="/post/"]')) {
    const url = a.href.split('?')[0].replace(/\/media$/, '');
    if (seen.has(url)) continue;
    let box = a;
    for (let i = 0; i < 9 && box.parentElement; i++) {
      box = box.parentElement;
      if ((box.innerText || '').trim().length > 110) break;
    }
    let lines = (box.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
    if (lines.length < 3) continue;
    // Metrics are the trailing run of numeric lines (likes, replies, reposts).
    const metrics = [];
    while (lines.length > 2 && num(lines[lines.length - 1]) !== null) {
      metrics.unshift(num(lines.pop()));
    }
    lines = lines.filter(s => !JUNK.test(s));
    if (lines.length < 2) continue;
    const author = lines[0];
    const date = lines.find(s => /^\d{2}\.\d{2}\.\d{4}$/.test(s)) ||
                 lines.find(s => /^\d+\s*(дн|ч|мин|г|год)\./.test(s)) || '';
    // Audio/music credit lines ("Artist · Song") sit at the card bottom and are not
    // post text — drop them so they do not pollute trend word counts.
    let body = lines.slice(1).filter(s => s !== date);
    while (body.length > 1 && body[body.length - 1].includes('·')) body.pop();
    const text = body.join('\n').trim();
    if (!text) continue;
    seen.add(url);
    out.push({
      author, date, text: text.slice(0, 900), url,
      likes: metrics[0] || 0, replies: metrics[1] || 0, reposts: metrics[2] || 0,
    });
    if (out.length >= limit) break;
  }
  return JSON.stringify(out);
}
"""

# Trending pass: scrape hashtags and repeated phrases out of the explore feed.
JS_TAGS = r"""
() => {
  const txt = document.body ? document.body.innerText : '';
  const tags = {};
  for (const m of txt.matchAll(/#[\p{L}\p{N}_]{2,40}/gu)) {
    const t = m[0].toLowerCase();
    tags[t] = (tags[t] || 0) + 1;
  }
  const words = {};
  for (const m of txt.matchAll(/\b[\p{L}]{4,24}\b/gu)) {
    const w = m[0].toLowerCase();
    if (/^(threads|перевести|translate|https|http|www|этот|который|очень|просто|тоже)$/.test(w)) continue;
    words[w] = (words[w] || 0) + 1;
  }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 40);
  return JSON.stringify({tags: top(tags), words: top(words)});
}
"""


def dump_posts(page, query, mode, limit):
    serp = "recent" if mode == "recent" else "top"
    for _ in range(3):  # the feed is virtualised: scroll to load more cards
        page.mouse.wheel(0, 1600)
        time.sleep(1.8)
    raw = page.evaluate(JS_POSTS, limit)
    posts = json.loads(raw)
    posts.sort(key=lambda p: p["likes"], reverse=True)
    return {"ok": True, "query": query, "mode": serp, "n": len(posts), "posts": posts}


def main():
    if len(sys.argv) < 4:
        raise SystemExit("usage: _threads_browse.py <query|-> <top|recent|trends> <limit>")
    query, mode, limit = sys.argv[1], sys.argv[2], int(sys.argv[3])
    url = (
        "https://www.threads.com/explore"
        if mode == "trends"
        else "https://www.threads.com/search?q=" + __import__("urllib.parse", fromlist=["quote"]).quote(query)
        + "&serp_type=" + ("recent" if mode == "recent" else "default")
    )
    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP, timeout=30000)
        ctx = browser.contexts[0] if browser.contexts else browser.new_context()
        page = ctx.new_page()
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=30000)
            page.wait_for_timeout(4500)
            body = page.evaluate("() => document.body ? document.body.innerText : ''")
            if not body.strip():
                print(json.dumps({"ok": False, "error": "empty body (login wall?)"}, ensure_ascii=False))
                return
            if mode == "trends":
                out = {"ok": True, "mode": "trends", "queries": [], "tags": [], "words": [], "posts": 0}
                tag_tally, word_tally, seen = {}, {}, set()
                for i, q in enumerate([x.strip() for x in query.split(",") if x.strip()]):
                    if i:
                        time.sleep(2.5)
                    page.goto(TREND_URL.format(q=__import__("urllib.parse", fromlist=["quote"]).quote(q)),
                              wait_until="domcontentloaded", timeout=30000)
                    page.wait_for_timeout(4200)
                    for _ in range(3):
                        page.mouse.wheel(0, 1700)
                        time.sleep(1.7)
                    got = json.loads(page.evaluate(JS_POSTS, 40))
                    texts = "\n".join(p["text"] for p in got)
                    for m in re.findall(r"#[\w\u00c0-\u024f\u0400-\u04ff\u1e00-\u1eff]{2,40}", texts):
                        tag_tally[m.lower()] = tag_tally.get(m.lower(), 0) + 1
                    for w in re.findall(r"\b[\w\u00c0-\u024f\u0400-\u04ff\u1e00-\u1eff]{4,24}\b", texts.lower()):
                        if w in STOP:
                            continue
                        word_tally[w] = word_tally.get(w, 0) + 1
                    out["queries"].append({"q": q, "n": len(got)})
                    out["posts"] += len(got)
                    for p_ in got:
                        seen.add(p_["url"])
                out["unique_posts"] = len(seen)
                out["tags"] = sorted(tag_tally.items(), key=lambda kv: -kv[1])[:limit]
                out["words"] = sorted(word_tally.items(), key=lambda kv: -kv[1])[:limit]
            else:
                out = dump_posts(page, query, mode, limit)
                if out["n"] == 0:
                    box = page.evaluate("() => document.body.innerText.slice(0, 300)")
                    out["note"] = "no posts parsed"
                    out["page_head"] = re.sub(r"\s+", " ", box)[:200]
            print(json.dumps(out, ensure_ascii=False))
        finally:
            page.close()


if __name__ == "__main__":
    main()
