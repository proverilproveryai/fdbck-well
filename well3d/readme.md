# Optical Feedback Well
### Миниатюрный оптический feedback-инструмент на Raspberry Pi 4

Проект представляет собой физическую видеопетлю обратной связи, построенную вокруг маленького TFT-дисплея, камеры и зеркального «колодца».

Камера установлена сверху и смотрит вниз на дисплей. Стенки колодца облицованы зеркалами, поэтому камера видит не только сам дисплей, но и его отражённые копии. Изображение камеры обрабатывается Raspberry Pi и снова выводится на внутренний дисплей, замыкая физическую feedback-петлю.

Дополнительно над дисплеем располагается прозрачная пластина из тонкого оргстекла, угол которой можно менять сервоприводом. Она работает как дополнительный оптический элемент: создаёт отражения, ghosting, блики и изменяет геометрию света внутри колодца.

Проект должен работать как самостоятельный realtime video instrument и одновременно отдавать обработанное изображение наружу по HDMI.

---

## 1. Основная идея

Базовая петля:

```text
               ┌──────────────────────────────┐
               │                              │
               ▼                              │
        Camera / CSI                          │
               │                              │
               ▼                              │
        Raspberry Pi 4                        │
               │                              │
        GPU / GLSL processing                 │
               │                              │
               ▼                              │
          Internal TFT                        │
               │                              │
               ▼                              │
       Mirrors / acrylic                      │
               │                              │
               └──────────────────────────────┘
```

Одновременно результат можно вывести наружу:

```text
Camera
  │
  ▼
GPU / GLSL
  │
  ├──► Internal TFT ──► optical well ──► Camera
  │
  └──► HDMI OUT 1080p60
```

Внешний HDMI не должен входить в feedback-петлю. Он является только мониторным/выходным трактом.

---

# 3. Общая конструкция

Примерная геометрия:

```text
                  CAMERA
                     ▼
              ┌───────────┐
              │           │
              │ \       / │
              │  \     /  │
              │ M \   / M │
              │ I  \ /  I │
              │ R   V   R │
              │ R  / \  R │
              │ O /   \ O │
              │ R       R │
              │           │
              │  acrylic  │
              │   /       │
              │  /        │
              │ ┌───────┐ │
              │ │  TFT  │ │
              │ └───────┘ │
              └───────────┘
```

Камера расположена по центру верхней крышки.

Внутренние стенки:

- четыре зеркала;
- желательно иметь возможность сравнить обычное зеркало и first-surface mirror;
- обычное зеркало может быть даже интереснее из-за слабого двойного отражения от передней поверхности стекла.

Дно:

- TFT 3–4";
- ориентир: 320×240 или 480×320;
- разрешение внутреннего TFT не обязано быть высоким — низкое разрешение может специально усиливать муар и физическую структуру изображения.

---

# 4. Подвижное оргстекло

Над TFT располагается тонкая прозрачная пластина.

Лучше не подвешивать её на четырёх лесках.

Предпочтительная механика:

```text
hinge
  ●──────────────── acrylic
                         \
                          \
                           ●
                           │
                         line
                           │
                         servo
```

Одна сторона закреплена на шарнире.

Вторая сторона поднимается леской или тонким тросом.

Рабочий диапазон:

```text
0° ───────────── примерно параллельно TFT
15°
30°
45°  ← один из наиболее интересных режимов
60°
```

Эффекты:

- дополнительное отражение;
- двойное отражение от двух поверхностей;
- ghost image;
- изменение света от зеркальных стен;
- изменение локального feedback gain;
- динамические блики;
- механическая модуляция картинки.

Можно предусмотреть небольшой люфт или режим вибрации пластины.

---

# 5. Raspberry Pi

## Рекомендуемая основа

**Raspberry Pi 4 Model B, 4 GB**

4 GB RAM для проекта более чем достаточно.

Основные ограничения:

- GPU;
- CPU;
- путь копирования видеобуферов;
- драйвер камеры;
- сложность GLSL;
- способ вывода на внутренний TFT.

RAM не является узким местом.

---

# 6. Целевой режим видео

Главная цель:

```text
Camera:      1920×1080 @ 60 real fps
Processing:  1920×1080 @ 60 fps
HDMI OUT:    1920×1080 @ 60 Hz
TFT:         отдельный локальный вывод
```

---

# 7. HDMI OUT

Raspberry Pi 4 способен выдавать 1920×1080 @ 60 Hz по HDMI.

Целевой внешний тракт:

```text
Camera 1080p60
      ↓
GPU texture
      ↓
GLSL
      ↓
final framebuffer
      ↓
HDMI 1080p60
```

---

# 8. Камера

## Главные требования

Камера должна иметь:

1. Raspberry Pi CSI/MIPI interface;
2. реальный 1920×1080 @ 60 fps;
3. поддержку Raspberry Pi 4;
4. поддержку `libcamera` / `rpicam`;
5. достаточно широкий угол;
6. возможность сфокусироваться примерно на 7–12 см;
7. желательно manual focus или M12 lens mount;
8. ручной контроль exposure и gain.

---

# 10. Почему угол около 80–120° кажется оптимальным

Очень широкий fisheye вроде 160–180°:

- показывает много стен;
- сильно уменьшает TFT в центре;
- сильно искажает перспективу.

Слишком узкая камера:

- почти не видит зеркальные стенки;
- превращает устройство просто в camera→screen feedback.

Для первой версии разумный диапазон:

```text
HFOV ≈ 80–120°
```

IMX290-83 находится у нижней границы и выглядит хорошим вариантом.

---

# 11. Расстояние камера → TFT

Для камеры примерно с:

```text
Horizontal FOV ≈ 83°
Vertical FOV   ≈ 47°
```

поле зрения можно оценить:

```text
width  = 2 * distance * tan(HFOV / 2)
height = 2 * distance * tan(VFOV / 2)
```

Ориентировочно:

| Расстояние | Видимая область |
|---:|---:|
| 60 мм | ~106 × 52 мм |
| 70 мм | ~124 × 61 мм |
| 80 мм | ~142 × 70 мм |
| 90 мм | ~159 × 78 мм |
| 100 мм | ~177 × 87 мм |

Для условного 3.5" TFT с активной областью около 71×53 мм:

### Вероятный sweet spot

```text
80–100 мм
```

Почему:

- TFT всё ещё достаточно большой;
- вокруг уже видны зеркальные стенки;
- конструкция остаётся компактной;
- появляется пространство для оргстекла.

Но первая механическая версия должна позволять двигать камеру.

Рекомендуемый диапазон прототипа:

```text
70–120 мм
```

После теста можно перейти к фиксированной высоте.

---

# 12. Внутренний TFT

Целевая диагональ:

```text
3.0–4.0"
```

Разрешение:

```text
320×240
или
480×320
```

Низкое разрешение здесь не обязательно является недостатком.

Наоборот, оно может давать:

- муар;
- видимые субпиксели;
- aliasing;
- дополнительные высокочастотные структуры;
- нестабильность при повторном захвате камерой.

---

# 13. Важный вопрос: интерфейс внутреннего дисплея

Способ подключения TFT пока нужно выбрать экспериментально.

### Вариант A — второй HDMI

Pi 4 имеет два micro-HDMI.

Плюсы:

- GPU-friendly;
- нормальная частота обновления;
- минимум CPU-копирования;
- легко создать отдельное окно/viewport.

Минусы:

- маленький HDMI TFT может быть дороже;
- большинство дешёвых 3.5" TFT физически больше, чем хотелось бы.

### Вариант B — DPI / DSI

Хороший вариант, если найдётся компактная матрица.

Плюсы:

- низкая latency;
- нормальный framebuffer;
- удобно для постоянной установки.

### Вариант C — SPI TFT

Подходит для быстрого прототипирования.

Минусы:

- реальный 60 fps на RGB565 может стать узким местом;
- требуется внимательно следить за bandwidth;
- может увеличить latency петли.

Для финальной версии предпочтительнее:

```text
HDMI / DPI / DSI
```

а не медленный SPI.

---

# 14. Software pipeline

Основной видеотракт лучше держать на GPU.

Предлагаемая схема:

```text
CSI Camera
    │
    ▼
libcamera / rpicam
    │
    ▼
DMA / zero-copy buffer
    │
    ▼
OpenGL ES texture
    │
    ├───────────────┐
    │               │
    ▼               ▼
camera image     GLSL generator
    │               │
    └───────┬───────┘
            ▼
         MIX shader
            │
            ▼
       post-processing
            │
      ┌─────┴───────────┐
      ▼                 ▼
Internal TFT         HDMI OUT
      │
      ▼
optical well
      │
      └────► camera
```

---

# 15. GLSL

GPU processing должен оставаться лёгким.

Базовый shader chain:

```text
input
 ↓
crop / zoom
 ↓
rotation / perspective
 ↓
levels
 ↓
color
 ↓
optional blur
 ↓
optional generator injection
 ↓
output
```

Потенциальные uniforms:

```text
uExposure
uGain
uBrightness
uContrast
uSaturation

uZoom
uRotation
uOffsetX
uOffsetY

uBlur
uSharpen
uGamma

uFeedbackMix
uGeneratorMix
uGeneratorScale
uGeneratorSpeed
uGeneratorPhase

uMirrorX
uMirrorY
uInvert

uAcrylicAngle
```

---

# 16. Generator / seed injection

Очень важная функция.

Внутренний TFT не обязан всегда получать только изображение камеры.

Можно подмешивать GLSL-generator:

```text
final =
    camera * (1.0 - generatorMix)
    +
    generator * generatorMix
```

Режимы:

```text
generatorMix = 0.00
```

чистый optical feedback.

```text
generatorMix = 0.01–0.05
```

очень слабое возбуждение системы.

```text
generatorMix = 1.00
```

чистый GLSL-паттерн, который затем физически проходит через оптическую систему.

Возможные seed generators:

- точка;
- кольцо;
- noise;
- cellular noise;
- stripes;
- checker;
- gradient;
- rotating line;
- signed distance field;
- reaction-diffusion-like seed;
- text;
- image.

---

# 17. Camera controls

Если драйвер камеры позволяет, в UI желательно вывести:

```text
Exposure time
Analogue gain
White balance
Red gain
Blue gain
Brightness
Contrast
Saturation
Sharpness
Focus / lens position
```

Особенно важны:

### Exposure

Фактически влияет на feedback gain.

### Analogue gain

Может перевести систему:

```text
decay
→ stable
→ self oscillation
→ clipping
```

### White balance

Может создавать цветовой дрейф от каждого оборота петли.

Для экспериментов желательно иметь возможность:

```text
AUTO exposure OFF
AUTO gain OFF
AUTO white balance OFF
```

---

# 18. Feedback stability

Система может иметь разные режимы:

```text
Gain < 1
```

изображение постепенно исчезает.

```text
Gain ≈ 1
```

долго живущие структуры.

```text
Gain > 1
```

самовозбуждение.

```text
Gain >> 1
```

уход в белый / цветной saturation / clipping.

Цель инструмента — позволить легко находить границу около:

```text
Gain ≈ 1
```

где возникают наиболее интересные структуры.

---

# 19. Web UI

Raspberry Pi поднимает локальный web-server.

Клиент подключается через:

```text
http://raspberrypi.local
```

или через IP адрес.

Предпочтительная архитектура:

```text
Browser
   │
WebSocket
   │
Node.js server
   │
   ├── GLSL uniforms
   ├── camera controls
   ├── servo target
   ├── presets
   └── system settings
```

Node.js не должен обрабатывать видеокадры.

Он используется только как control plane.

---

# 20. Предлагаемые вкладки UI

## CAMERA

```text
Exposure
Gain
White Balance
Brightness
Contrast
Saturation
Sharpness
```

## OPTICS

```text
Digital crop
Zoom
Rotation
Mirror X
Mirror Y
Servo / Acrylic angle
```

## FEEDBACK

```text
Input gain
Gamma
Black level
White level
Blur
Sharpen
Color decay
```

## GENERATOR

```text
Type
Mix
Scale
Speed
Rotation
Phase
Color
```

## OUTPUT

```text
TFT enable
HDMI enable
Resolution
FPS
Fullscreen
```

## PRESETS

```text
Save
Load
Randomize
Morph
```

---

# 21. Servo

Для наклона оргстекла достаточно маленького сервопривода.

Важно:

**не питать серво непосредственно от слабой линии Pi без расчёта.**

Рекомендуется:

```text
5V PSU
 ├── Raspberry Pi
 └── Servo power

GND PSU
 ├── Raspberry Pi GND
 └── Servo GND
```

Управляющий PWM:

```text
GPIO → servo signal
```

Желательно использовать:

- аппаратный PWM;
- `pigpio`;
- отдельный PWM-controller типа PCA9685, если появится несколько сервоприводов.

---

# 22. Возможные дополнительные механические параметры

В будущем можно моторизовать:

```text
Acrylic angle
Camera height
Camera rotation
Lens focus
Internal light
```

Тогда устройство становится полноценным оптико-механическим синтезатором.

---

# 24. Материалы зеркал

Стоит сравнить:

## Обычное бытовое зеркало

Плюсы:

- дешёвое;
- легко найти;
- даёт слабое вторичное отражение;
- потенциально интересный ghosting.

## First-surface mirror

Плюсы:

- чистое отражение;
- меньше паразитных дублей.

Минус:

- дороже;
- возможно даже слишком «правильно» для этого проекта.

Первая версия может намеренно использовать обычные зеркала.

---

# 25. Корпус

Ориентировочные внутренние размеры первой версии:

```text
Width:   90–120 mm
Depth:   90–120 mm
Height:  100–140 mm
```

Точная геометрия зависит от:

- TFT;
- объектива;
- минимального фокуса;
- механизма оргстекла.

Камера должна быть спрятана за матовой чёрной верхней панелью.

Причина:

зеркала иначе начнут отражать:

- PCB камеры;
- CSI-шлейф;
- винты;
- внутренности корпуса.

Лучше оставить только маленькое отверстие вокруг объектива.

---

# 27. Что может стать bottleneck

По приоритету:

1. плохой путь копирования camera buffers;
2. тяжёлый GLSL;
3. неудобный вывод на SPI TFT;
4. камера, реально не выдающая 1080p60;
5. автоматические camera algorithms;
6. thermal throttling Pi;
7. Servo EMI / power dips.

---

# 29. Latency

Для optical feedback важнее latency, чем абсолютное разрешение.

Каждый оборот:

```text
camera exposure
+
camera readout
+
ISP
+
buffer
+
shader
+
display refresh
+
optics
```

Даже один лишний framebuffer может изменить характер feedback.

Поэтому желательно:

- low buffer count;
- отключать лишнюю синхронизацию;
- избегать CPU round trips;
- проверять mailbox/triple buffering;
- измерять end-to-end latency камерой или LED-тестом.

---

# 30. Предлагаемый software stack

Один из разумных вариантов:

```text
Raspberry Pi OS Bookworm
libcamera / rpicam
C++ video engine
EGL
OpenGL ES 3.x
DRM / KMS
Node.js
WebSocket
GPIO / pigpio or libgpiod
```

Node.js:

```text
UI / presets / WebSocket
```

C++:

```text
camera
buffers
GPU
GLSL
display output
```

Это лучше, чем пытаться сделать весь realtime pipeline внутри Node.js.

---

# 40. Главная идея проекта

Цель — не максимально чистое изображение.

Цель — построить управляемую физическую рекурсивную систему, где программный framebuffer и реальная оптика становятся частями одного feedback loop.

Вместо:

```text
Feedback TOP
```

получается:

```text
GLSL
  ↓
TFT
  ↓
mirrors
  ↓
acrylic
  ↓
lens
  ↓
sensor
  ↓
GLSL
```

А параметры синтезатора становятся одновременно цифровыми и физическими:

```text
GAIN
EXPOSURE
FOCUS
ZOOM
ROTATION
COLOR
SEED
ACRYLIC ANGLE
MIRROR GEOMETRY
DISPLAY BRIGHTNESS
```

Именно сочетание физической оптики с программно управляемым GLSL делает устройство интереснее обычного software feedback.
