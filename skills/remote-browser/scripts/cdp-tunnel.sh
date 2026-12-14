#!/usr/bin/env bash
# SSH-туннель до CDP удалённого браузера. Идемпотентен: уже поднятый и живой не трогает.
#
#   cdp-tunnel.sh 9445 9444 my-host          # поднять (или переподнять зависший)
#   cdp-tunnel.sh 9445 9444 my-host --status # поднят и отвечает? (exit 0/1)
#   cdp-tunnel.sh 9445 9444 my-host --down   # снять
#
# Один источник правды для всех скиллов, которые ходят в удалённые браузеры:
# browser-scout (обычный Chrome, 9222) и zalo (cloak-браузер, 9444/9446).
set -uo pipefail

LOCAL="${1:?нужен локальный порт}"
REMOTE="${2:?нужен удалённый порт}"
HOST="${3:?нужен ssh-хост}"
MODE="${4:-up}"

SPEC="${LOCAL}:127.0.0.1:${REMOTE}"

# Живость проверяется по факту ответа CDP, а не по наличию процесса.
# Разница принципиальна: после отправки крупного файла через туннель ssh-процесс
# остаётся, но перестаёт пересылать (30.11.2026 так «живой» туннель давал
# connectOverCDP: Timeout). pgrep такой туннель считал поднятым и переиспользовал.
responsive() {
  curl -s --max-time 5 "http://127.0.0.1:${LOCAL}/json/version" 2>/dev/null | grep -q Browser
}

# Кто слушает локальный порт. pgrep по строке ненадёжен: туннель мог быть поднят
# на тот же локальный порт с другим удалённым — шаблон его не найдёт, а порт занят.
port_pids() { lsof -nP -iTCP:"${LOCAL}" -sTCP:LISTEN -t 2>/dev/null || true; }

port_taken() { [ -n "$(port_pids)" ]; }

is_ssh() {
  local pids; pids=$(port_pids)
  [ -z "$pids" ] && return 1
  # shellcheck disable=SC2046
  ps -o comm= -p $(echo "$pids" | tr '\n' ',' | sed 's/,$//') 2>/dev/null | grep -qi 'ssh'
}

kill_stale() {
  local pids; pids=$(port_pids)
  if [ -n "$pids" ]; then
    # shellcheck disable=SC2086
    kill $pids 2>/dev/null || true
    sleep 2
    pids=$(port_pids)
    if [ -n "$pids" ]; then
      # shellcheck disable=SC2086
      kill -9 $pids 2>/dev/null || true
      sleep 1
    fi
  fi
  pkill -f "ssh .*:127.0.0.1:${REMOTE}" >/dev/null 2>&1 || true
  sleep 1
}

case "$MODE" in
  --status)
    if responsive; then
      echo "туннель ${SPEC} → ${HOST}: поднят и отвечает"
      exit 0
    elif is_ssh; then
      echo "туннель ${SPEC}: ssh держит порт, но CDP не отвечает (висячий)"
      exit 1
    elif port_taken; then
      echo "порт ${LOCAL} занят не-ssh процессом: $(port_pids | tr '\n' ' ')"
      exit 1
    else
      echo "туннель ${SPEC}: нет"
      exit 1
    fi
    ;;
  --down)
    kill_stale
    echo "туннель ${SPEC} снят"
    exit 0
    ;;
  *)
    if responsive; then
      echo "туннель ${SPEC} уже поднят"
      exit 0
    fi
    if port_taken; then
      echo "порт ${LOCAL} занят, CDP не отвечает — освобождаем" >&2
      kill_stale
    fi
    ssh -f -N -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes \
        -L "$SPEC" "$HOST" || { echo "ssh не поднялся: $HOST" >&2; exit 1; }
    # ssh -f возвращается раньше, чем порт готов: ждём ответа CDP до 10 с
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      sleep 1
      if responsive; then
        echo "туннель ${SPEC} → ${HOST} поднят"
        exit 0
      fi
    done
    echo "туннель поднят, но CDP на ${REMOTE} не отвечает — браузер запущен?" >&2
    exit 2
    ;;
esac
