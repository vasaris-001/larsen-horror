#!/bin/bash

if [ -n "$1" ]; then
  DEVICE="$1"
else
  [ -f .env ] && source .env
  DEVICE="${DEVICE_ADDR}"
fi

if [ -z "$DEVICE" ]; then
  echo "Не задан адрес. Использование: ./watch-log.sh <ip:port>"
  exit 1
fi

LOG_DIR="/storage/emulated/0/Android/data/com.mojang.minecraftpe/files/games/com.mojang/logs"
CURRENT_FILE=""
OFFSET=1

cleanup() {
  echo -e "\n[watch-log] Остановка..."
  exit 0
}
trap cleanup SIGINT SIGTERM

echo "[watch-log] Подключение к $DEVICE..."
adb connect "$DEVICE" > /dev/null 2>&1

if ! adb -s "$DEVICE" shell echo ok > /dev/null 2>&1; then
  echo "[watch-log] Ошибка подключения. Проверьте IP/порт."
  exit 1
fi

while true; do
  LATEST=$(adb -s "$DEVICE" shell "ls -t \"$LOG_DIR\" 2>/dev/null | head -n 1" | tr -d '\r')

  if [ -z "$LATEST" ]; then
    sleep 3
    continue
  fi

  # Новый файл = новая сессия
  if [ "$LATEST" != "$CURRENT_FILE" ]; then
    CURRENT_FILE="$LATEST"
    OFFSET=1
    clear
    echo "════════════════════════════════════════════"
    echo " СЕССИЯ: $CURRENT_FILE"
    echo " $(date '+%H:%M:%S')"
    echo "════════════════════════════════════════════"
  fi

  # Читаем только новые байты начиная с OFFSET
  NEW=$(adb -s "$DEVICE" shell "tail -c +${OFFSET} \"$LOG_DIR/$CURRENT_FILE\" 2>/dev/null" | tr -d '\r')

  if [ -n "$NEW" ]; then
    echo "$NEW" | grep -v '^$'
    # Сдвигаем OFFSET на размер файла
    NEW_SIZE=$(adb -s "$DEVICE" shell "stat -c %s \"$LOG_DIR/$CURRENT_FILE\" 2>/dev/null" | tr -d '\r\n ')
    [ -n "$NEW_SIZE" ] && OFFSET=$((NEW_SIZE + 1))
  fi

  sleep 2
done