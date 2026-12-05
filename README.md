# fdbck-well

Стенд для Raspberry Pi 4 Model B с CSI-камерой Waveshare IMX290-83 IR-CUT, внутренним экраном MPI3501 (SPI, 480×320) и внешним HDMI. Загрузчик открывается по адресу **http://rpi-projects.local:8765**. Выбор проекта поднимает отдельный сервер с контролами видеотеста.

Для уже настроенной Pi есть [короткая инструкция по SSH и заливке](DEPLOY.md).

## Если SSH уже работает

Приглашение `proveryalkin@pipedalus` показывает логин `proveryalkin` и текущее имя устройства `pipedalus`. Для этого стенда сменить имя Pi на `rpi-projects`. Переустанавливать систему для этого не нужно.

**На Pi в уже открытой SSH-сессии.** Сначала узнать текущий IP, затем открыть настройки:

```sh
ip -br -4 addr
sudo raspi-config
```

Выбрать **System Options → Hostname**, ввести `rpi-projects` и выйти через **Finish**. Выполнить `sudo reboot`, если утилита сама не предложила перезагрузку. После загрузки на Mac выполнить `ssh -o ConnectTimeout=5 proveryalkin@rpi-projects.local`. Если имя с `.local` ещё не находится, сначала войти по текущему IP. Дальше перейти к разделу **2**, чтобы установить пакеты и настроить камеру и экраны. [Настройка имени Raspberry Pi](https://www.raspberrypi.com/documentation/computers/configuration.html)

## 1. Записать карту и войти по SSH

**На Mac.** В Raspberry Pi Imager выбрать Raspberry Pi 4 и **Raspberry Pi OS Lite (64-bit), Debian 13 Trixie**. В настройках записываемого образа указать:

- Имя устройства — `rpi-projects`.
- Логин — `proveryalkin` (или свой, тогда подставлять его в команды ниже). Задать пароль пользователя.
- Свою Wi-Fi сеть, пароль от неё и страну Wi-Fi.
- В разделе удалённого доступа включить SSH. Для первого раза можно выбрать вход по паролю.

Если Pi уже настроена, использовать её текущие имя и логин. Если SSH не включён, на локальной консоли Pi выполнить `sudo systemctl enable --now ssh`. [Raspberry Pi Imager](https://www.raspberrypi.com/documentation/computers/imager.html)

**На Raspberry Pi.** При выключенном питании подключить камеру к CSI, MPI3501 к GPIO и монитор к micro-HDMI0 (разъём ближе к питанию). Для первого запуска использовать монитор с поддержкой 720p. Вставить карту, включить Pi и дождаться загрузки.

**На Mac.** Открыть «Терминал» и выполнить:

```sh
ssh -o ConnectTimeout=5 proveryalkin@rpi-projects.local
```

При первом входе SSH покажет отпечаток ключа устройства и спросит, продолжать ли подключение. Если это ваша Pi, ввести `yes` и нажать Enter. Затем ввести пароль пользователя Pi. При вводе пароля символы на экране не появятся.

После входа в начале строки будет что-то вроде `proveryalkin@rpi-projects:~ $`. Команды в этой вкладке теперь выполняются на Pi. Команда `exit` вернёт в терминал Mac. Если имя с `.local` не находится, посмотреть IP Pi в списке устройств роутера или выполнить `hostname -I` на локальной консоли Pi. В команде `ssh proveryalkin@IP_МАЛИНЫ` замени `IP_МАЛИНЫ` фактическим адресом. [SSH и локальные имена Raspberry Pi](https://www.raspberrypi.com/documentation/computers/remote-access.html)

### Настроить вход по ключу для последующих заливок

**На Mac.** Если ключа ещё нет, создать его командой `ssh-keygen -t ed25519`. На вопрос о пути нажать Enter, чтобы сохранить ключ в стандартную папку. Если команда сообщает, что файл ключа уже существует, отказаться от перезаписи и использовать существующий ключ. Для стандартного ключа Ed25519 выполнить:

```sh
ssh-copy-id -i ~/.ssh/id_ed25519.pub proveryalkin@rpi-projects.local
ssh proveryalkin@rpi-projects.local
```

Первый вызов попросит пароль пользователя Pi, второй проверит вход по ключу. Если ключ защищён парольной фразой, его можно один раз добавить в агент командой `ssh-add ~/.ssh/id_ed25519`. На новой карте публичный ключ можно сразу указать в Raspberry Pi Imager в настройках SSH. [Настройка входа по ключу](https://www.raspberrypi.com/documentation/computers/remote-access.html)

## 2. Подготовить систему и устройства

**На Pi в SSH-сессии.** Один раз установить зависимости:

```sh
sudo apt update
sudo apt install --no-install-recommends nodejs rsync curl avahi-daemon network-manager dnsmasq-base python3-dbus \
  rpicam-apps-lite gstreamer1.0-tools gstreamer1.0-libcamera \
  gstreamer1.0-plugins-base gstreamer1.0-plugins-bad libdrm-tests \
  build-essential pkg-config libdrm-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev
sudo systemctl enable --now avahi-daemon
```

Если на этой Pi ранее разворачивался PiPedalus, установщик проверит старую службу `pipedalus-ap.service`. Если она включена, на локальной консоли Pi или по Ethernet выполнить `sudo systemctl disable --now pipedalus-ap.service`. Так встроенным Wi-Fi будет управлять точка fdbck-well. Уже сохранённые профили NetworkManager остаются доступны. На чистой карте этот шаг пропускается.

**На Pi в SSH-сессии.** Сохранить копию настроек и открыть конфигурацию:

```sh
sudo cp -n /boot/firmware/config.txt /boot/firmware/config.txt.before-fdbck-well
sudo nano /boot/firmware/config.txt
```

В секции `[all]` заменить штатное `camera_auto_detect=1` на `camera_auto_detect=0` и добавить настройки камеры и экрана. Если `camera_auto_detect` уже задан в другом месте файла, оставить одно эффективное значение. Сохранить штатную строку `dtoverlay=vc4-kms-v3d`.

```ini
camera_auto_detect=0
dtoverlay=imx290,clock-frequency=37125000
dtoverlay=piscreen,drm,rotate=0,speed=16000000
```

В Nano нажать `Ctrl+O`, Enter, затем `Ctrl+X`. Для теста с HDMI0 открыть второй файл:

```sh
sudo cp -n /boot/firmware/cmdline.txt /boot/firmware/cmdline.txt.before-fdbck-well
sudo nano /boot/firmware/cmdline.txt
```

Добавить `video=HDMI-A-1:1280x720@60` в конец существующей строки через пробел. Файл должен остаться одной строкой. Сохранить, закрыть Nano и выполнить `sudo reboot`. SSH-сессия завершится, а Pi снова будет доступна после загрузки. [Образы Raspberry Pi OS](https://www.raspberrypi.com/software/operating-systems/) · [Конфигурация HDMI](https://www.raspberrypi.com/documentation/computers/configuration.html) · [Настройка камеры Waveshare](https://www.waveshare.com/wiki/IMX290-83_IR-CUT_Camera) · [Параметры overlay `piscreen`](https://raw.githubusercontent.com/raspberrypi/linux/rpi-6.18.y/arch/arm/boot/dts/overlays/README)

## 3. Залить проект с Mac

Выполнить команды из [инструкции по SSH и заливке](DEPLOY.md). При первой заливке скрипт попросит придумать и повторить **пароль точки `fdbck-well-setup`**. Он потребуется для входа с телефона и ручного включения точки из меню. Последующие обновления используют сохранённый профиль.

Если установка не запустилась, скрипт попытается восстановить предыдущую версию. При обновлении работающий видеотест остановится. Сохранённые сети Wi-Fi и настройки загрузки Pi находятся вне заливки.

Предварительно посмотреть список файлов можно командой `./deploy.sh --dry-run proveryalkin@rpi-projects.local`. Если работает вход только по IP, подставить его вместо `rpi-projects.local`.

## 4. Открыть меню и проверить видео

**В браузере на Mac или телефоне.** В общей локальной сети открыть **http://rpi-projects.local:8765**, а после подключения к точке Pi — **http://192.168.4.1:8765**. Нажать **«Запустить»**, затем **«Открыть контролы»**. Выбрать **«Тестовый шаблон»**, проверить **«Только TFT»** и **«Только HDMI»** по очереди. Между проверками нажимать **«Остановить»**. Затем выбрать **«CSI-камера»** и **«TFT и HDMI»**, запустить видео и убедиться, что живое изображение видно на обоих экранах.

HDMI показывает поток 720p с целевыми 30 кадрами/с. Для TFT сохраняются размер 480×320 и пропорции кадра. Если ветка TFT не успевает, она пропускает старые кадры. Показ продолжается при закрытой странице. Остановка проекта через меню останавливает и видео. Меню рассчитано на доверенную локальную сеть.

### Проверить цвет и частоту обновления TFT

Для полноэкранного обновления по SPI один кадр RGB565 занимает 480 × 320 × 16 = 2 457 600 бит. Таблица показывает предел передачи пикселей при заданной частоте SPI. Реальный экран обновляется медленнее из-за команд, пауз в передаче и работы драйвера. [Драйвер ILI9486 в ядре Raspberry Pi](https://raw.githubusercontent.com/raspberrypi/linux/rpi-6.18.y/drivers/gpu/drm/tiny/ili9486.c)

| Частота SPI | 480×320, кадров/с | 320×320, кадров/с |
|---|---:|---:|
| 16 МГц | 6,5 | 9,8 |
| 24 МГц | 9,8 | 14,6 |
| 32 МГц | 13,0 | 19,5 |

В таблице приведены пределы шины. Источник выдаёт до 30 кадров/с. Режим **«Квадрат 320×320»** обновляет центральную область на всю высоту TFT и оставляет по 80 чёрных пикселей с каждой стороны. Камера и движущийся шаблон обрезаются по центру без растяжения. Цветовые полосы и серый градиент умещаются целиком с сохранением пропорций. HDMI получает широкоформатный сигнал. [Механизм частичного обновления в Linux DRM](https://raw.githubusercontent.com/raspberrypi/linux/rpi-6.18.y/drivers/gpu/drm/drm_damage_helper.c)

1. **На Pi по SSH** проверить настройку через `grep -n piscreen /boot/firmware/config.txt`. Для этого сравнения установить `speed=32000000` в существующей строке `dtoverlay=piscreen,...` через `sudo nano /boot/firmware/config.txt`, сохранить и выполнить `sudo reboot`. Если на 32 МГц видны ошибки передачи, вернуть последнюю стабильную частоту. Для MPI3501 производитель указывает 32 МГц как максимум. [Характеристики MPI3501](https://lcdwiki.com/3.5inch_RPi_Display#Key_Parameters)
2. После заливки выбрать **«Цветовые полосы» → «TFT и HDMI» → «Квадрат 320×320»**. Сравнить цвета на двух выходах. Остановить видео и так же проверить **«Серый градиент»**. Если есть запись с 64 МГц, сравнить её с тем же тестом при стабильной частоте. Отметить, какие оттенки изменились и какие сливаются. Калибровку можно оценить по постоянному сдвигу различимых оттенков.
3. Переключиться на **«Тестовый шаблон»** и снять TFT телефоном за 10 секунд реального времени. В журнале на Pi строки `TFT DRM:` каждые пять секунд показывают частоту завершённых обновлений драйвера. На записи отдельно оценить частоту видимых кадров и построчную границу. Затем проверить живую камеру одновременно на TFT и HDMI.

```sh
sudo journalctl -u rpi-projects.service -b -f -g 'TFT DRM:'
```

Для контрольного сравнения при той же частоте SPI можно остановить видео и выбрать **«Framebuffer»**. Это штатный режим панели. При ошибке запуска квадрата сохранить сообщение из панели и вывод `modetest -M ili9486 -c` с Pi.

### Проверить фокус, искажения и настройки камеры

У Waveshare IMX290-83 IR-CUT объектив 3,95 мм с фиксированным фокусом. В этом модуле нет программной регулировки фокуса и оптического зума. Цифровой зум доступен через обрезку кадра. Текущий видеотракт выводит геометрию изображения без коррекции. Коррекция яркости и цвета по полю кадра в ISP не выпрямляет линии. [Спецификация Waveshare](https://www.waveshare.com/product/modules/cameras-audio-video/imx290-83-ir-cut-camera.htm) · [Обработка изображения в Raspberry Pi](https://www.raspberrypi.com/documentation/accessories/camera-software.html)

В веб-панели остановить видео, чтобы освободить камеру. Временно поместить плоскую сетку с мелкими деталями на место TFT, держать её параллельно плоскости сенсора и осветить равномерно. Проверить резкость на фактическом расстоянии от передней части объектива до TFT. Если расстояние ещё выбирается, сравнить кадры на 7, 10 и 12 см. Проверить резкость в центре и по краям, а изгиб линий оценивать по полному кадру.

**На Pi по SSH** при неизменном положении камеры и сетки снять полный кадр и центральную область. Значение ROI ниже берёт половину ширины и высоты, что даёт приблизительно 2× цифрового увеличения. В третьем кадре можно сравнить пробную выдержку 8 мс, усиление 2× и ручные коэффициенты баланса белого. [Опции `roi`, `shutter`, `gain` и `awbgains`](https://www.raspberrypi.com/documentation/accessories/camera-software.html)

```sh
rpicam-hello --list-cameras
rpicam-still -n -t 1500 --width 1920 --height 1080 -o /tmp/fdbck-camera-1x.jpg
rpicam-still -n -t 1500 --width 1920 --height 1080 --roi 0.25,0.25,0.5,0.5 -o /tmp/fdbck-camera-2x.jpg
rpicam-still -n -t 1500 --width 1920 --height 1080 --shutter 8000 --gain 2 --awbgains 1.6,1.3 -o /tmp/fdbck-camera-manual.jpg
```

**На Mac, вне SSH-сессии** скачать снимки и открыть их для сравнения:

```sh
scp 'proveryalkin@rpi-projects.local:/tmp/fdbck-camera-*.jpg' ~/Downloads/
```

## 5. Подключить Pi к Wi-Fi через её точку

1. Если Pi за 30 секунд не получит адрес по Wi-Fi, она поднимет точку **fdbck-well-setup**. Когда Pi уже подключена к Wi-Fi, открыть обычное меню, ввести пароль точки и нажать **«Включить точку настройки»**. Встроенный Wi-Fi переключится на свою точку. Ethernet продолжит работать.
2. На телефоне или Mac выбрать сеть **fdbck-well-setup**, ввести пароль точки и вручную открыть **http://192.168.4.1:8765**. Если телефон предупредит, что у сети нет интернета, остаться подключённым. Выбор проектов и видеотест доступны с этой же страницы.
3. В разделе **«Wi-Fi»** выбрать существующую сеть или ввести её имя вручную. Поддерживаются открытые сети и WPA2-Personal. Для скрытой сети отметить **«Скрытая сеть»**. Ввести пароль сети и нажать **«Подключить Pi к сети»**.
4. Когда точка пропадёт из списка, переключить телефон или Mac на выбранную сеть и открыть **http://rpi-projects.local:8765**. Если Pi не получит адрес примерно за 30 секунд, её точка появится снова. Подключиться к ней и открыть страницу по `192.168.4.1`, чтобы увидеть ошибку.

После успешного подключения сеть сохраняется для следующих запусков. Пока точка активна, она остаётся доступной до ручного переключения или перезагрузки. Пароль точки и пароли сохранённых сетей хранятся в NetworkManager. [Режим точки и DHCP в NetworkManager](https://networkmanager.dev/docs/api/latest/nm-settings-nmcli.html)

### Настройка Wi-Fi из терминала

**На Pi через локальную консоль или по SSH через Ethernet.** Добавить сеть так, чтобы при переключении Wi-Fi остался доступ к устройству. Пароль запросит `nmcli`.

```sh
sudo nmcli --ask device wifi connect "SSID"
nmcli -f NAME,UUID,TYPE connection show
sudo nmcli connection modify uuid "<UUID>" connection.autoconnect yes
```

По умолчанию у профилей одинаковый приоритет. Если нужен порядок, задать более предпочтительной сети больший `connection.autoconnect-priority`. После перезапуска NetworkManager сам выбирает доступный сохранённый профиль. Для проверки поочерёдно оставить доступной каждую из двух сетей, убедиться, что Pi подключается к ней и открывается по тому же `.local`-адресу с клиента в этой сети. При недоступном mDNS проверить, что точка доступа пропускает локальный multicast и позволяет клиентам обращаться друг к другу. Текущие IP показывает `hostname -I` на Pi. [mDNS на Raspberry Pi OS](https://www.raspberrypi.com/documentation/computers/remote-access.html) · [Приоритет профилей NetworkManager](https://www.networkmanager.dev/docs/api/latest/nm-settings-nmcli.html)

## Диагностика

- **SSH молчит или сообщает `Could not resolve hostname`.** На Mac выполнить `ssh -v -o ConnectTimeout=5 proveryalkin@rpi-projects.local`. Если остановилось на `resolving` или имя не нашлось, проверить, что Mac и Pi в одной сети. На локальной консоли Pi команды `whoami`, `hostname` и `hostname -I` покажут логин, имя и адрес. Если консоль недоступна, посмотреть IP в списке устройств роутера. Затем попробовать SSH по IP.
- **SSH сообщает `Connection refused`.** На локальной консоли Pi выполнить `sudo systemctl enable --now ssh`. При `Permission denied` сверить имя пользователя, пароль или публичный ключ.
- **SSH работает, браузер не открывает меню.** На Pi выполнить `systemctl status rpi-projects.service --no-pager` и `curl -fsS http://127.0.0.1:8765/api/projects`. Если обе команды успешны, попробовать `http://IP_МАЛИНЫ:8765` с фактическим IP Pi. Если сервис остановлен, посмотреть его журнал.
- **Точка не появляется.** Проверить `nmcli device status` и `rfkill list` на Pi. Если страна Wi-Fi не задана, выбрать её в `sudo raspi-config`, в разделе **Localisation Options → WLAN Country**.
- **Меню работает, видео не начинается.** Посмотреть ошибку в панели и журнал ниже. Проверить тестовый шаблон на каждом выходе отдельно и обнаружение камеры.

**На Pi в SSH-сессии.** Чтобы смотреть журнал и одновременно запускать тест с телефона:

```sh
sudo journalctl -u rpi-projects.service -u fdbck-network.service -b -f
```

Нажать `Ctrl+C`, чтобы закрыть просмотр журнала. Для проверки камеры и драйверов:

```sh
systemctl status rpi-projects.service avahi-daemon
systemctl status fdbck-network.service NetworkManager.service
nmcli device status
rfkill list
rpicam-hello --list-cameras
modetest -M vc4 -c
modetest -M ili9486 -c
for f in /sys/class/graphics/fb*/name; do printf '%s: ' "$f"; cat "$f"; done
for plugin in libcamerasrc kmssink fbdevsink; do gst-inspect-1.0 "$plugin" >/dev/null || break; done
```

В списке камер должен появиться IMX290. Драйвер TFT должен создать framebuffer с `ili9486` в имени. Сравнить режим HDMI и размер TFT с настройкой выше. Перед самостоятельным захватом через `rpicam-hello` остановить видео в панели, чтобы освободить камеру.

Из корня репозитория `node --test` проверяет серверы и проксирование с заглушкой GStreamer. Команда `python3 -B -m unittest discover -s test -p 'test_network.py'` проверяет переключения с заглушкой NetworkManager. Для сквозного теста серверов требуется доступ к локальным портам. Работу точки, автоподключение и изображение проверить на Pi.
