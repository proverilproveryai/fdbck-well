#!/bin/bash
set -euo pipefail

upload=${1:-}
if (( EUID != 0 )) || [[ ! "$upload" =~ ^/tmp/fdbck-well-upload\.[A-Za-z0-9]{8}$ ]]; then
  printf 'Запустите установку через deploy.sh с Mac.\n' >&2
  exit 2
fi

app=/opt/fdbck-well
services=(fdbck-network.service rpi-projects.service)
unit_dir=/etc/systemd/system
if [[ ! -x /usr/bin/node ]] || ! command -v curl >/dev/null ||
   ! command -v dnsmasq >/dev/null || ! /usr/bin/python3 -B -c 'import dbus' 2>/dev/null; then
  printf 'На Pi нужны пакеты nodejs, curl, dnsmasq-base и python3-dbus. См. README.\n' >&2
  exit 1
fi
if [[ ! -f "$upload/src/launcher.mjs" || ! -f "$upload/network/service.py" ||
      ! -f "$upload/native/tft-square.c" ]]; then
  printf 'Заливка неполная. Повторите deploy.sh.\n' >&2
  exit 1
fi
exec 9>/run/lock/fdbck-well-deploy.lock
if ! flock -n 9; then
  printf 'Заливка уже идёт. Дождитесь её завершения.\n' >&2
  exit 1
fi
if systemctl is-active --quiet pipedalus-ap.service || systemctl is-enabled --quiet pipedalus-ap.service 2>/dev/null; then
  printf 'Напрямую или по Ethernet отключите старую точку: sudo systemctl disable --now pipedalus-ap.service\n' >&2
  exit 1
fi

if curl --noproxy '*' -fsS --connect-timeout 1 --max-time 1 \
  http://127.0.0.1:8765/api/network 2>/dev/null | grep -Eq '"mode":"switching"'; then
  printf 'Дождитесь окончания переключения Wi-Fi, затем повторите заливку.\n' >&2
  exit 1
fi

build_libraries=(libdrm gstreamer-app-1.0 gstreamer-video-1.0)
have_build_dependencies() {
  command -v cc >/dev/null && command -v pkg-config >/dev/null &&
    pkg-config --exists "${build_libraries[@]}"
}

if ! have_build_dependencies; then
  printf 'Устанавливаю на Pi пакеты для сборки TFT. Первый запуск может занять несколько минут.\n'
  if ! apt-get update ||
     ! apt-get install -y --no-install-recommends build-essential pkg-config libdrm-dev \
       libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev ||
     ! have_build_dependencies; then
    printf 'Пакеты для TFT установить не удалось. Проверьте вывод apt и доступ Pi к репозиториям.\n' >&2
    exit 1
  fi
fi

work=$(mktemp -d /opt/.fdbck-well-deploy.XXXXXXXX)
had_app=0
switching=0

finish() {
  local status=$? recovered=1 service unit
  trap - EXIT
  trap '' HUP INT TERM
  if (( status != 0 && switching )); then
    printf 'Ошибка обновления. Восстанавливаю предыдущую установку.\n' >&2
    for service in "${services[@]}"; do
      if [[ -f "$unit_dir/$service" || -f "$work/$service.active" ]]; then
        systemctl stop "$service" || recovered=0
      fi
      if [[ -f "$work/$service.enabling" ]]; then
        systemctl disable "$service" || recovered=0
      fi
    done
    if [[ -e "$work/previous-app" ]]; then
      if [[ -e "$app" ]]; then
        mv -T -- "$app" "$work/rejected-app" || recovered=0
      fi
      mv -T -- "$work/previous-app" "$app" || recovered=0
    elif (( !had_app )) && [[ -e "$app" ]]; then
      mv -T -- "$app" "$work/rejected-app" || recovered=0
    fi
    for service in "${services[@]}"; do
      unit=$unit_dir/$service
      if [[ -f "$work/previous/$service" ]]; then
        install -m 0644 -- "$work/previous/$service" "$unit" || recovered=0
      else
        rm -f -- "$unit" || recovered=0
      fi
    done
    systemctl daemon-reload || recovered=0
    for service in "${services[@]}"; do
      if [[ -f "$work/$service.active" ]]; then
        systemctl start "$service" || recovered=0
      fi
    done
    if (( recovered )); then
      printf 'Предыдущее состояние восстановлено.\n' >&2
    else
      printf 'Восстановление завершилось с ошибкой. Резервные файлы оставлены в %s\n' "$work" >&2
      exit "$status"
    fi
  fi
  rm -rf -- "$work"
  exit "$status"
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Copy the complete release before stopping the service.
install -d -m 0755 "$work/new-app" "$work/new-app/src" "$work/new-app/public" \
  "$work/new-app/network" "$work/new-app/native" "$work/new" "$work/previous"
install -m 0644 -- "$upload"/src/*.mjs "$work/new-app/src/"
install -m 0644 -- "$upload"/public/* "$work/new-app/public/"
install -m 0644 -- "$upload"/network/*.py "$work/new-app/network/"
printf 'Собираю компонент вывода на TFT.\n'
build_flags=$(pkg-config --cflags --libs "${build_libraries[@]}")
read -r -a flags <<< "$build_flags"
cc -std=c11 -O2 -Wall -Wextra "$upload/native/tft-square.c" \
  -o "$work/new-app/native/tft-square" "${flags[@]}"
for service in "${services[@]}"; do
  install -m 0644 -- "$upload/systemd/$service" "$work/new/$service"
  if [[ -f "$unit_dir/$service" ]]; then
    install -m 0644 -- "$unit_dir/$service" "$work/previous/$service"
  fi
  if systemctl is-active --quiet "$service"; then touch "$work/$service.active"; fi
  if systemctl is-enabled --quiet "$service" 2>/dev/null; then touch "$work/$service.enabled"; fi
done
if [[ -e "$app" ]]; then had_app=1; fi
if ! getent passwd rpi-projects >/dev/null; then
  useradd --system --user-group --no-create-home --shell /usr/sbin/nologin rpi-projects
fi
if ! systemctl is-active --quiet NetworkManager.service; then
  printf 'На Pi должен работать NetworkManager. См. README.\n' >&2
  exit 1
fi
/usr/bin/python3 -B "$work/new-app/network/service.py" --setup-hotspot --if-missing

switching=1
for service in rpi-projects.service fdbck-network.service; do
  if [[ -f "$work/previous/$service" || -f "$work/$service.active" ]]; then
    systemctl stop "$service"
  fi
done
if (( had_app )); then
  mv -T -- "$app" "$work/previous-app"
fi
mv -T -- "$work/new-app" "$app"
for service in "${services[@]}"; do
  install -m 0644 -- "$work/new/$service" "$unit_dir/$service"
done
systemctl daemon-reload
systemctl start "${services[@]}"

healthy=0
for (( attempt=0; attempt<12; attempt++ )); do
  if systemctl is-active --quiet fdbck-network.service &&
    systemctl is-active --quiet rpi-projects.service &&
    curl --noproxy '*' -fsS --connect-timeout 1 --max-time 1 \
      http://127.0.0.1:8765/api/projects 2>/dev/null | grep -F '"id":"fdbck-well"' >/dev/null &&
    curl --noproxy '*' -fsS --connect-timeout 1 --max-time 1 \
      http://127.0.0.1:8765/api/network 2>/dev/null | grep -F '"hotspotName":"fdbck-well-setup"' >/dev/null; then
    healthy=1
    break
  fi
  sleep 1
done
if (( !healthy )); then
  journalctl -u rpi-projects.service -u fdbck-network.service -n 30 --no-pager >&2 || true
  printf 'Загрузчик или сетевой сервис не ответили после запуска.\n' >&2
  exit 1
fi
for service in "${services[@]}"; do
  if [[ ! -f "$work/$service.enabled" ]]; then
    touch "$work/$service.enabling"
    systemctl enable "$service"
  fi
done
