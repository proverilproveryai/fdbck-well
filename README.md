# fdbck-well

Стенд для Raspberry Pi 4 Model B с CSI-камерой Waveshare IMX290-83 IR-CUT, внутренним экраном MPI3501 (SPI, 480×320) и внешним HDMI. Загрузчик открывается по адресу **http://rpi-projects.local:8765**. Выбор проекта поднимает отдельный сервер с контролами видеотеста.

## Подготовить Raspberry Pi

1. В Raspberry Pi Imager выбрать **Raspberry Pi OS Lite (64-bit), Debian 13 Trixie**. В настройках образа задать hostname `rpi-projects`, пользователя для администрирования, страну Wi-Fi, первую сеть и SSH.
2. При выключенной Pi подключить камеру к CSI, MPI3501 к GPIO и монитор к micro-HDMI0 (разъём ближе к питанию). Для первого запуска использовать монитор, поддерживающий 720p.
3. После загрузки подключиться по SSH. Установить зависимости из репозиториев Raspberry Pi OS.

```sh
sudo apt update
sudo apt install --no-install-recommends nodejs avahi-daemon network-manager \
  rpicam-apps-lite gstreamer1.0-tools gstreamer1.0-libcamera \
  gstreamer1.0-plugins-base gstreamer1.0-plugins-bad libdrm-tests
sudo systemctl enable --now avahi-daemon
```

Сохранить резервную копию `/boot/firmware/config.txt`. В секции `[all]` заменить штатное `camera_auto_detect=1` на `camera_auto_detect=0` и добавить overlay камеры и экрана. Если `camera_auto_detect` уже задан в другом месте файла, оставить одно эффективное значение. Сохранить штатную строку `dtoverlay=vc4-kms-v3d`.

```ini
camera_auto_detect=0
dtoverlay=imx290,clock-frequency=37125000
dtoverlay=piscreen,drm,rotate=0,speed=16000000
```

Для воспроизводимого теста с HDMI0 добавить `video=HDMI-A-1:1280x720@60` в конец существующей строки `/boot/firmware/cmdline.txt` через пробел. Сохранить файл одной строкой. Перезагрузить Pi.

[Raspberry Pi OS](https://www.raspberrypi.com/software/operating-systems/) · [Конфигурация HDMI](https://www.raspberrypi.com/documentation/computers/configuration.html) · [Настройка камеры Waveshare](https://www.waveshare.com/wiki/IMX290-83_IR-CUT_Camera) · [Параметры overlay `piscreen`](https://raw.githubusercontent.com/raspberrypi/linux/rpi-6.18.y/arch/arm/boot/dts/overlays/README)

## Установить загрузчик

Скопировать репозиторий на Pi и выполнить из его корня. Загрузчику нужны только перечисленные ниже файлы. Установка npm-зависимостей не требуется.

```sh
getent passwd rpi-projects >/dev/null ||
  sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin rpi-projects
sudo install -d /opt/fdbck-well/src /opt/fdbck-well/public
sudo install -m 0644 src/*.mjs /opt/fdbck-well/src/
sudo install -m 0644 public/* /opt/fdbck-well/public/
sudo install -m 0644 systemd/rpi-projects.service /etc/systemd/system/rpi-projects.service
sudo systemctl daemon-reload
sudo systemctl enable rpi-projects.service
sudo systemctl restart rpi-projects.service
```

Открыть **http://rpi-projects.local:8765** с устройства в той же локальной сети. Нажать **«Запустить»**, затем **«Открыть контролы»**. Сервер проекта слушает только `127.0.0.1:8766`. Загрузчик проксирует запросы к нему по пути `/projects/fdbck-well/`. Меню рассчитано на доверенную локальную сеть.

В контролах сначала проверить **«Тестовый шаблон»** отдельно на TFT и HDMI. Затем выбрать **«CSI-камера»** и **«TFT и HDMI»**. HDMI показывает поток 720p с целевыми 30 кадрами/с. Ветка TFT пропускает до 5 кадров/с. Закрытие страницы не прерывает показ. Остановка проекта через меню останавливает и видео.

## Сохранить дополнительные сети Wi-Fi

Подключиться к новой сети через локальную консоль Pi или через Ethernet, чтобы при переключении сети остался доступ к устройству. Пароль запросит `nmcli`.

```sh
sudo nmcli --ask device wifi connect "SSID"
nmcli -f NAME,UUID,TYPE connection show
sudo nmcli connection modify uuid "<UUID>" connection.autoconnect yes
```

По умолчанию у профилей одинаковый приоритет. Если нужен порядок, задать более предпочтительной сети больший `connection.autoconnect-priority`. После перезапуска NetworkManager сам выбирает доступный сохранённый профиль. Для проверки поочерёдно оставить доступной каждую из двух сетей, убедиться, что Pi подключается к ней и открывается по тому же `.local`-адресу с клиента в этой сети. При недоступном mDNS проверить, что точка доступа пропускает локальный multicast и позволяет клиентам обращаться друг к другу. Текущие IP показывает `hostname -I` на Pi. [mDNS на Raspberry Pi OS](https://www.raspberrypi.com/documentation/computers/remote-access.html) · [Приоритет профилей NetworkManager](https://www.networkmanager.dev/docs/api/latest/nm-settings-nmcli.html)

## Диагностика

```sh
systemctl status rpi-projects.service avahi-daemon
journalctl -u rpi-projects.service -b -f
rpicam-hello --list-cameras
modetest -M vc4 -c
modetest -M ili9486 -c
for f in /sys/class/graphics/fb*/name; do printf '%s: ' "$f"; cat "$f"; done
for plugin in libcamerasrc kmssink fbdevsink; do gst-inspect-1.0 "$plugin" >/dev/null || break; done
```

В списке камер должен появиться IMX290. Драйвер TFT должен создать framebuffer с `ili9486` в имени. Сравнить режим HDMI и размер TFT с настройкой выше. Перед самостоятельным захватом через `rpicam-hello` остановить видео в панели, чтобы освободить камеру.

Локальная проверка серверов и жизненного цикла с заглушкой GStreamer запускается из корня репозитория командой `node --test`. Для сквозного теста серверов требуется доступ к локальным портам. Проверки изображения и фактического автоподключения выполняются на Pi.
