import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { terminate } from './process.mjs';

const graphics = '/sys/class/graphics';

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

export function pipelineArgs({ source, output }, tft) {
  const args = [
    '-m',
    ...(source === 'camera' ? ['libcamerasrc'] : ['videotestsrc', 'is-live=true', 'pattern=ball']),
    '!', 'video/x-raw,format=NV12,colorimetry=bt709,width=1280,height=720,framerate=30/1',
    '!', 'tee', 'name=video'
  ];
  const branch = ['video.', '!', 'queue', 'leaky=downstream', 'max-size-buffers=2',
    'max-size-bytes=0', 'max-size-time=0', '!'];
  if (output !== 'tft') {
    args.push(...branch, 'kmssink', 'driver-name=vc4', 'sync=false');
  }
  if (output !== 'hdmi') {
    args.push(...branch, 'videorate', 'drop-only=true', '!', 'video/x-raw,framerate=5/1',
      '!', 'videoscale', 'add-borders=true', '!', 'videoconvert',
      '!', 'video/x-raw,width=480,height=320,pixel-aspect-ratio=1/1',
      '!', 'fbdevsink', 'device=' + tft, 'sync=false');
  }
  return args;
}

export function createVideo(executable = process.env.FDBCK_GST_LAUNCH ?? 'gst-launch-1.0') {
  let child;
  let state = 'stopped';
  let error = null;
  let selection = { source: 'camera', output: 'both' };
  let stopping;

  function stopWorker() {
    // gst-launch handles SIGINT and takes the pipeline to NULL before exiting.
    stopping ??= terminate(child, 2500, 'SIGINT');
    return stopping;
  }

  function status() {
    return { state, error, ...selection };
  }

  function start(next) {
    if (child) return false;
    selection = next;
    error = null;
    const tft = next.output === 'hdmi' ? null : findTft();
    if (next.output !== 'hdmi' && !tft) {
      state = 'error';
      error = 'TFT ILI9486 не найден. Проверьте драйвер, /dev/fbN и проводку.';
      return true;
    }

    state = 'starting';
    const worker = spawn(executable, pipelineArgs(next, tft), {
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
      if (state === 'starting' &&
          /from element "pipeline0" \(state-changed\).*new-state=\(GstState\)playing\b/i.test(line)) {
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
      console.error('GStreamer process:', cause);
      if (state !== 'stopping') error = 'Не удалось запустить GStreamer. Смотрите журнал.';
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
