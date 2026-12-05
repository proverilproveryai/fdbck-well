#!/bin/bash
set -euo pipefail

usage() {
  printf 'Использование: %s [--dry-run] пользователь@хост\n' "${0##*/}"
}

dry_run=0
case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  --dry-run) dry_run=1; shift ;;
esac
if [[ $# != 1 || ! "$1" =~ ^[a-z_][a-z0-9_-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]]; then
  usage >&2
  exit 2
fi
target=$1
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

files=(src/*.mjs public/*.html public/*.js public/*.css network/*.py native/tft-square.c
  systemd/rpi-projects.service systemd/fdbck-network.service systemd/install-release.sh)
printf 'Raspberry Pi: %s\nФайлы для заливки:\n' "$target"
for file in "${files[@]}"; do
  if [[ ! -f "$file" || -L "$file" ]]; then
    printf 'Нужен обычный файл %s\n' "$file" >&2
    exit 1
  fi
  printf '  %s\n' "$file"
done
if (( dry_run )); then
  exit 0
fi

connection=$(mktemp -d /tmp/fdbck-well-ssh.XXXXXXXX)
socket=$connection/socket
ssh_options=(-S "$socket" -o ConnectTimeout=5 -o ConnectionAttempts=1
  -o ServerAliveInterval=5 -o ServerAliveCountMax=2)
upload=
cleanup() {
  if [[ -n "$upload" ]]; then
    ssh "${ssh_options[@]}" -o BatchMode=yes "$target" "rm -rf -- '$upload'" >/dev/null 2>&1 || true
  fi
  ssh -S "$socket" -O exit "$target" >/dev/null 2>&1 || true
  rmdir -- "$connection" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

printf 'Подключаюсь к %s по SSH.\n' "$target"
if ! upload=$(ssh "${ssh_options[@]}" -o ControlMaster=auto -o ControlPersist=60 "$target" \
  'command -v rsync >/dev/null || { echo "На Pi нужен rsync. Выполните sudo apt install rsync" >&2; exit 1; }; mktemp -d /tmp/fdbck-well-upload.XXXXXXXX'); then
  printf 'Не удалось подготовить заливку на Pi. Проверьте адрес и вход по SSH.\n' >&2
  exit 1
fi
if [[ ! "$upload" =~ ^/tmp/fdbck-well-upload\.[A-Za-z0-9]{8}$ ]]; then
  upload=
  printf 'Не удалось получить путь временной папки на Pi.\n' >&2
  exit 1
fi

if ! rsync -rtzR -e "ssh ${ssh_options[*]}" -- "${files[@]}" "$target:$upload/"; then
  printf 'Ошибка передачи файлов. Установленная версия продолжает работать.\n' >&2
  exit 1
fi

printf 'Устанавливаю обновление и проверяю загрузчик.\n'
if ! ssh -t "${ssh_options[@]}" "$target" "sudo /bin/bash '$upload/systemd/install-release.sh' '$upload'"; then
  printf 'Заливка не подтверждена. Проверьте сообщения выше и журнал сервиса на Pi.\n' >&2
  exit 1
fi
printf 'Готово. Меню открывается по адресу http://%s:8765\n' "${target#*@}"
