#!/usr/bin/env python3
"""Threads через браузер: поиск и тренды по чужим постам.

Официальный keyword_search отдаёт чужие посты только после App Review
(Advanced access), поэтому публичный поиск идёт тем же путём, что видит человек:
страница поиска в уже залогиненном Chrome на хосте с браузером.

    threads_browser.py search "cà phê đà nẵng" [--recent] [--limit 12] [--json]
    threads_browser.py trends "danang,coffee,美食" [--top 15] [--json]
    threads_browser.py budget                 # сколько запросов осталось на сутки

ГЛАВНОЕ: запросы считаются. Движок тратит один запрос на каждый поисковый URL,
бюджет по умолчанию 30 в сутки и пауза 10 секунд между запросами. Поднимать
бюджет — только осознанно: браузерный скрейп не имеет документированной квоты,
и единственный лимит там — терпение Meta.
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import shlex
import shutil
import subprocess
import sys
import time
import datetime as dt

HERE = pathlib.Path(__file__).resolve().parent
REMOTE_HELPER = HERE / "_threads_browse.py"
CDP_HEAL = HERE.parent.parent / "remote-browser" / "scripts" / "cdp_heal.py"

STATE = pathlib.Path(os.environ.get(
    "THREADS_BUDGET_FILE",
    pathlib.Path.home() / ".local" / "state" / "threads-browser" / "budget.json",
)).expanduser()
DAILY_CAP = int(os.environ.get("THREADS_DAILY_CAP", "30"))
MIN_GAP = float(os.environ.get("THREADS_MIN_GAP", "10"))


def remote_host() -> str:
    host = os.environ.get("BROWSER_SSH_HOST", "")
    cfg = os.environ.get("SKILLS_CONFIG", "")
    if not host and cfg:
        try:
            host = json.loads(pathlib.Path(cfg).expanduser().read_text()) \
                .get("remoteBrowser", {}).get("sshHost", "")
        except Exception:
            pass
    return host or "spex"


# ────────────────────────────────────────────────────── бюджет запросов

def _load_budget() -> list[float]:
    if not STATE.exists():
        return []
    try:
        stamps = json.loads(STATE.read_text())
    except Exception:
        return []
    cutoff = time.time() - 86400
    return [float(t) for t in stamps if float(t) > cutoff]


def _save_budget(stamps: list[float]) -> None:
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(stamps))
    STATE.chmod(0o600)


def spend(n: int = 1) -> None:
    """Списать n запросов или отказаться."""
    stamps = _load_budget()
    if len(stamps) + n > DAILY_CAP:
        oldest = min(stamps) if stamps else time.time()
        free_at = dt.datetime.fromtimestamp(oldest + 86400).strftime("%H:%M")
        raise SystemExit(
            f"бюджет исчерпан: {len(stamps)}/{DAILY_CAP} за сутки. "
            f"Следующий слот освободится в {free_at}. "
            "Не гони лишние запросы — Meta мягко банит за частый скрейп."
        )
    if stamps:
        wait = MIN_GAP - (time.time() - max(stamps))
        if wait > 0:
            time.sleep(wait)
    stamps.append(time.time())
    _save_budget(stamps)


def cmd_budget(_args) -> None:
    stamps = _load_budget()
    print(f"использовано {len(stamps)}/{DAILY_CAP} поисковых запросов за скользящие 24ч")
    print(f"файл: {STATE}")
    if stamps:
        print(f"последний: {dt.datetime.fromtimestamp(max(stamps)):%d.%m %H:%M}")


# ────────────────────────────────────────────────────── запуск на хосте

def _lim(sec: int, cmd: list[str]) -> subprocess.CompletedProcess:
    if shutil.which("timeout"):
        cmd = ["timeout", str(sec), *cmd]
    return subprocess.run(cmd, capture_output=True, text=True)


def run_remote(query: str, mode: str, limit: int, budget: bool = True) -> dict:
    if budget:
        spend(max(1, len([q for q in query.split(',') if q.strip()])) if mode == 'trends' else 1)
    host = remote_host()
    ssh = ["ssh", "-o", "ConnectTimeout=10", "-o", "BatchMode=yes", host]
    tmp = "/tmp/_threads_browse.py"

    up = _lim(60, ["scp", "-q", "-o", "ConnectTimeout=10", str(REMOTE_HELPER), f"{host}:{tmp}"])
    if up.returncode != 0:
        raise SystemExit(f"не залил скрипт на {host}: {up.stderr.strip()[:200]}")

    # Зависшая пустая вкладка вешает connect_over_cdp у всех заданий.
    if CDP_HEAL.exists():
        _lim(30, ["scp", "-q", str(CDP_HEAL), f"{host}:/tmp/cdp_heal.py"])
        _lim(60, [*ssh, "python3 /tmp/cdp_heal.py || true"])

    cmd = [*ssh, f"cd /tmp && python3 {tmp} {shlex.quote(query)} {mode} {limit}"]
    proc = _lim(180, cmd)
    out = (proc.stdout or "").strip()
    if not out:
        raise SystemExit(f"пусто с {host}: {(proc.stderr or '')[:300]}")
    try:
        return json.loads(out.splitlines()[-1])
    except json.JSONDecodeError:
        raise SystemExit(f"не JSON с {host}: {out[:300]}")


# ────────────────────────────────────────────────────── вывод

def show_trends(res: dict, as_json: bool) -> None:
    if as_json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return
    if not res.get("ok"):
        print(f"не вышло: {res.get('error') or res}")
        return
    print(f"постов собрано: {res.get('posts')} (уникальных {res.get('unique_posts','?')}) "
          f"по запросам: {', '.join(q['q'] for q in res.get('queries', []))}\n")
    if res.get("tags"):
        print("ХЕШТЕГИ")
        for tag, n in res["tags"]:
            print(f"  {n:3d}  {tag}")
    if res.get("words"):
        print("\nСЛОВА")
        for w, n in res["words"]:
            print(f"  {n:3d}  {w}")


def show_search(res: dict, as_json: bool) -> None:
    if as_json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return
    posts = res.get("posts", [])
    if not posts:
        print(f"«{res.get('query')}» — пусто ({res.get('mode')}). {res.get('page_head','')}")
        return
    print(f"«{res['query']}» — {res['n']} постов ({res['mode']})\n")
    for p in posts:
        when = p.get("date") or "?"
        print(f"@{p['author']}  {when}  ♥{p['likes']} 💬{p['replies']}")
        for line in (p["text"] or "").splitlines()[:4]:
            print(f"  {line}")
        print(f"  {p['url']}\n")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("search", help="поиск постов")
    s.add_argument("query")
    s.add_argument("--recent", action="store_true", help="свежее вместо популярного")
    s.add_argument("--limit", type=int, default=12)
    s.add_argument("--json", action="store_true")
    s.set_defaults(func=lambda a: show_search(
        run_remote(a.query, "recent" if a.recent else "top", a.limit), a.json))

    s = sub.add_parser("trends", help="тренды: частые теги и слова по набору запросов")
    s.add_argument("queries", help="через запятую: danang,coffee")
    s.add_argument("--top", type=int, default=15)
    s.add_argument("--json", action="store_true")
    s.set_defaults(func=lambda a: show_trends(
        run_remote(a.queries, "trends", a.top), a.json))

    s = sub.add_parser("budget", help="остаток суточного бюджета")
    s.set_defaults(func=cmd_budget)

    args = ap.parse_args()
    args.func(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
