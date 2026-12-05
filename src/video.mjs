import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { terminate } from './process.mjs';

const graphics = '/sys/class/graphics';
const squareWorker = fileURLToPath(new URL('../native/tft-square', import.meta.url));
const testPatterns = { pattern: 'ball', bars: 'smpte100', gradient: 'gradient' };

function findTft() {
  if (!existsSync(graphics)) return null;
  for (const name of readdirSync(graphics)) {
    if (!/^fb\d+$/.test(name)) continue;
    const driver = readFileSync(graphics + '/' + name + '/name', 'utf8').trim();
    const device = '/dev/' + name;
    if (/ili9486/i.test(driver) && existsSync(device)) return device;
  }
  return null;
}

export function pipelineArgs({ source, output, tftBackend = 'fbdev' }, tft) {
  const args = [
    ...(output !== 'hdmi' && tftBackend === 'square' ? [] : ['-m']),
    ...(source === 'camera' ? ['libcamerasrc'] : ['videotestsrc', 'is-live=true', 'pattern=' + testPatterns[source]]),
    '!', 'video/x-raw,format=NV12,colorimetry=bt709,width=1280,height=720,framerate=30/1',
    '!', 'tee', 'name=video'
  ];
  const branch = ['video.', '!', 'queue', 'leaky=downstream', 'max-size-bytes=0', 'max-size-time=0'];
  if (output !== 'tft') {
    args.push(...branch, 'max-size-buffers=2', '!', 'kmssink', 'driver-name=vc4', 'sync=false');
  }
  if (output !== 'hdmi' && tftBackend === 'square') {
    const colorTest = source === 'bars' || source === 'gradient';
    args.push(...branch, 'max-size-buffers=1', '!');
    if (colorTest) {
      args.push('videoscale', 'add-borders=true');
    } else {
      args.push('videocrop', 'left=280', 'right=280', '!', 'videoscale');
    }
    args.push('!', 'videoconvert',
      '!', 'video/x-raw,format=RGB16,width=320,height=320,pixel-aspect-ratio=1/1',
      '!', 'appsink', 'name=tft_square', 'max-buffers=1', 'drop=true', 'sync=false',
      'async=false', 'wait-on-eos=false');
  } else if (output !== 'hdmi') {
    const caps = 'video/x-raw,width=480,height=320,pixel-aspect-ratio=1/1';
    args.push(...branch, 'max-size-buffers=1', '!', 'videoscale', 'add-borders=true', '!', 'videoconvert', '!');
    if (tftBackend === 'kms') {
      // In modesetting mode kmssink submits each page flip in its vsync path.
      args.push(caps + ',format=RGB16', '!', 'kmssink', 'driver-name=ili9486',
        'force-modesetting=true', 'skip-vsync=false', 'sync=false');
    } else {
      args.push(caps, '!', 'fbdevsink', 'device=' + tft, 'sync=false');
    }
  }
  return args;
}

export function createVideo(executable = process.env.FDBCK_GST_LAUNCH ?? 'gst-launch-1.0',
                            squareExecutable = squareWorker) {
  let child;
  let state = 'stopped';
  let error = null;
  let selection = { source: 'camera', output: 'both', tftBackend: 'fbdev' };
  let stopping;

  function stopWorker() {
    // gst-launch handles SIGINT and takes the pipeline to NULL before exiting.
    stopping ??= terminate(child, 2500, 'SIGINT');
    return stopping;
  }

  function status() {
    return { state, error, ...selection };
  }

  function start({ source, output: target, tftBackend = 'fbdev' }) {
    if (child) return false;
    selection = { source, output: target, tftBackend };
    error = null;
    const needsFramebuffer = target !== 'hdmi' && tftBackend === 'fbdev';
    const tft = needsFramebuffer ? findTft() : null;
    if (needsFramebuffer && !tft) {
      state = 'error';
      error = 'TFT ILI9486 не найден. Проверьте драйвер, /dev/fbN и проводку.';
      return true;
    }

    state = 'starting';
    const square = target !== 'hdmi' && tftBackend === 'square';
    const worker = spawn(square ? squareExecutable : executable, pipelineArgs(selection, tft), {
      env: { ...process.env, LC_ALL: 'C', GST_DEBUG_NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child = worker;
    const timeout = setTimeout(() => {
      if (state !== 'starting') return;
      error = 'Видеопоток не запустился вовремя. Смотрите журнал.';
      state = 'stopping';
      void stopWorker();
    }, 10000);

    let diagnostic;
    const output = createInterface({ input: worker.stdout });
    output.on('line', line => {
      if (square && line.startsWith('TFT DRM: ')) console.log(line);
      const ready = square ? line === 'FDBCK_TFT_READY' :
        /from element "pipeline0" \(state-changed\).*new-state=\(GstState\)playing\b/i.test(line);
      if (state === 'starting' && ready) {
        clearTimeout(timeout);
        state = 'running';
      }
    });
    const errors = createInterface({ input: worker.stderr });
    errors.on('line', line => {
      console.error('GStreamer:', line);
      if (/\bERROR\b/.test(line)) diagnostic = line.slice(0, 400);
    });
    worker.once('error', cause => {
      console.error('Video process:', cause);
      if (state !== 'stopping') {
        error = square ? 'Не удалось запустить компонент «Квадрат 320×320». Смотрите журнал.' :
          'Не удалось запустить GStreamer. Смотрите журнал.';
      }
    });
    worker.once('close', (code, signal) => {
      clearTimeout(timeout);
      if (state !== 'stopping' && error === null) {
        error = diagnostic ?? 'Видеопроцесс завершился (' + (signal ?? code) + '). Смотрите журнал.';
      }
      child = undefined;
      stopping = undefined;
      state = error ? 'error' : 'stopped';
    });
    return true;
  }

  async function stop() {
    if (child) {
      if (state !== 'stopping') {
        state = 'stopping';
        error = null;
      }
      await stopWorker();
    }
  }

  return { start, stop, status };
}
