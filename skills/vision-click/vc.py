#!/usr/bin/env python3
"""vision-click: скриншот -> локальная vision-модель -> координаты -> клик мышкой.

Использование:
  vc.py shot                      # только скриншот
  vc.py ask "<что нажать>"        # спросить модель, вернуть координаты (не кликать)
  vc.py click "<что нажать>"      # найти и кликнуть
  vc.py run "<задача>"            # цикл: скриншот -> действие -> клик/ввод -> ...
"""
import base64, io, json, os, subprocess, sys, time, urllib.request
from PIL import Image

BASE = os.path.expanduser("~/work/vision-click")
SHOT = f"{BASE}/shot.png"
MODELS = json.load(open(os.path.expanduser("~/.pi/agent/models.json")))
PROV = MODELS["providers"]["omlx-remote"]
URL = PROV["baseUrl"].rstrip("/") + "/chat/completions"
KEY = PROV["apiKey"]
MODEL = PROV["models"][0]["id"]


def shot():
    """Скриншот всего экрана, приведённый к логическим точкам (cliclick ждёт их)."""
    subprocess.run(["screencapture", "-x", SHOT], check=True)
    im = Image.open(SHOT)
    # Retina: пикселей в 2 раза больше, чем логических точек
    lw, lh = logical_size()
    if im.size != (lw, lh):
        im = im.resize((lw, lh), Image.LANCZOS)
    im.save(SHOT)
    return im.size


def logical_size():
    import Quartz
    d = Quartz.CGMainDisplayID()
    b = Quartz.CGDisplayBounds(d)
    return int(b.size.width), int(b.size.height)


def b64(path=SHOT):
    return base64.b64encode(open(path, "rb").read()).decode()


SYS = """Ты управляешь мышкой и клавиатурой на macOS через скриншоты.
Отвечай ТОЛЬКО валидным JSON без markdown, одной строкой.
Формат: {"action":"click"|"dblclick"|"type"|"key"|"scroll"|"wait"|"done",
         "x":число,"y":число,  (для click/dblclick — ЦЕНТР элемента в пикселях скриншота)
         "text":"строка",      (для type)
         "key":"return|escape|tab|cmd+a|...", (для key)
         "dy":число,           (для scroll)
         "why":"коротко что видишь"}
Координаты x,y — в пикселях ЭТОГО скриншота, от левого верхнего угла.
Всегда сначала смотри на скриншот и находи реальный элемент."""


def ask(goal, history=None, shot_path=SHOT, timeout=180):
    w, h = Image.open(shot_path).size
    msgs = [{"role": "system", "content": SYS}]
    if history:
        msgs.extend(history)
    msgs.append({"role": "user", "content": [
        {"type": "text", "text": f"Размер скриншота: {w}x{h}.\nЗадача: {goal}\nЧто делать?"},
        {"type": "image_url", "image_url": {"url": "data:image/png;base64," + b64(shot_path)}},
    ]})
    body = json.dumps({"model": MODEL, "messages": msgs, "temperature": 0.1,
                       "max_tokens": 2000}).encode()
    req = urllib.request.Request(URL, data=body, headers={
        "Content-Type": "application/json", "Authorization": f"Bearer {KEY}"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = json.load(r)
    msg = d["choices"][0]["message"]
    # модель «думающая»: если content пуст (весь бюджет ушёл в reasoning), берём reasoning
    txt = (msg.get("content") or msg.get("reasoning_content") or "").strip()
    dt = time.time() - t0
    return parse(txt), txt, dt


def parse(txt):
    s = txt.strip()
    if s.startswith("```"):
        s = s.split("```")[1] if "```" in s[3:] else s.strip("`")
    i, j = s.find("{"), s.rfind("}")
    if i < 0 or j < 0:
        raise ValueError(f"модель вернула не JSON: {txt[:200]}")
    return json.loads(s[i:j+1])


def click(x, y, dbl=False):
    # c:x,y без предварительного движения часто не срабатывает —
    # сначала ведём курсор, даём UI устояться, потом кликаем
    subprocess.run(["cliclick", f"m:{x},{y}", "w:250"], check=True)
    subprocess.run(["cliclick", f"dc:{x},{y}" if dbl else f"c:{x},{y}"], check=True)


def do(action):
    a = action.get("action", "wait")
    if a in ("click", "dblclick"):
        click(action["x"], action["y"], dbl=(a == "dblclick"))
    elif a == "type":
        subprocess.run(["cliclick", "t:" + action["text"]], check=True)
    elif a == "key":
        subprocess.run(["cliclick", "kp:" + action["key"]], check=True)
    elif a == "scroll":
        subprocess.run(["cliclick", "kd:cmd", f"w:{action.get('dy', -300)}"], check=True)
    return a


def main():
    if len(sys.argv) < 2:
        print(__doc__); return
    cmd = sys.argv[1]
    arg = " ".join(sys.argv[2:])
    if cmd == "shot":
        print(shot())
    elif cmd == "ask":
        shot()
        a, raw, dt = ask(arg)
        print(f"{dt:.1f}s {raw[:200]}")
        print(json.dumps(a, ensure_ascii=False))
    elif cmd == "click":
        shot()
        a, raw, dt = ask(arg)
        print(f"{dt:.1f}s -> {a.get('action')} {a.get('x')},{a.get('y')} | {a.get('why','')[:60]}")
        do(a)
    elif cmd == "run":
        history = []
        for step in range(int(os.environ.get("VC_STEPS", "15"))):
            shot()
            a, raw, dt = ask(arg, history=history)
            print(f"[{step+1}] {dt:.1f}s {a.get('action')} {a.get('x','')},{a.get('y','')} "
                  f"{a.get('text','')[:30]} | {a.get('why','')[:60]}")
            if a.get("action") == "done":
                break
            do(a)
            # напоминаем модели, что она уже сделала — иначе она вечно кликает в то же поле
            history.append({"role": "assistant", "content": raw})
            history.append({"role": "user", "content": [
                {"type": "text", "text": f"Ты сделал: {a.get('action')} "
                    f"{a.get('x','')},{a.get('y','')} {a.get('text','')}. "
                    f"Вот новый скриншот. Продолжай задачу: {arg}. Если всё готово — action=done."},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64," + b64()}},
            ]})
            time.sleep(float(os.environ.get("VC_PAUSE", "1.5")))
    else:
        print(__doc__)


if __name__ == "__main__":
    main()
