import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { terminate } from '../src/process.mjs';
import { createVideo, pipelineArgs } from '../src/video.mjs';

async function availablePorts() {
  const sockets = [createServer(), createServer()];
  await Promise.all(sockets.map(socket => {
    socket.listen(0, '127.0.0.1');
    return once(socket, 'listening');
  }));
  const ports = sockets.map(socket => socket.address().port);
  await Promise.all(sockets.map(socket => new Promise(resolve => socket.close(resolve))));
  return ports;
}

async function eventually(check) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(50);
  }
  assert.fail('Timed out waiting for state');
}

test('one camera feeds separate HDMI and SPI framebuffer branches', () => {
  const args = pipelineArgs({ source: 'camera', output: 'both' }, '/dev/fb3');
  assert.equal(args.filter(arg => arg === 'libcamerasrc').length, 1);
  const hdmiStart = args.indexOf('video.');
  const tftStart = args.lastIndexOf('video.');
  assert.ok(hdmiStart >= 0 && tftStart > hdmiStart);

  const hdmi = args.slice(hdmiStart, tftStart);
  assert.ok(hdmi.includes('driver-name=vc4'));
  assert.ok(hdmi.includes('leaky=downstream'));
  assert.ok(hdmi.includes('max-size-buffers=2'));

  const tft = args.slice(tftStart);
  assert.ok(tft.includes('device=/dev/fb3'));
  assert.ok(tft.includes('leaky=downstream'));
  assert.ok(tft.includes('max-size-buffers=1'));
  assert.ok(tft.includes('add-borders=true'));
  assert.ok(tft.includes('video/x-raw,width=480,height=320,pixel-aspect-ratio=1/1'));
  assert.ok(!tft.includes('videorate'));
  assert.ok(tft.every(arg => !arg.includes('framerate=')));
});

test('direct DRM page-flips RGB565 on ILI9486 and leaves the HDMI branch alone', () => {
  const args = pipelineArgs({ source: 'camera', output: 'both', tftBackend: 'kms' });
  const baseline = pipelineArgs({ source: 'camera', output: 'both' }, '/dev/fb3');
  const tftStart = args.lastIndexOf('video.');
  assert.deepEqual(args.slice(0, tftStart), baseline.slice(0, baseline.lastIndexOf('video.')));

  const tft = args.slice(tftStart);
  assert.deepEqual(tft.slice(-7), [
    'video/x-raw,width=480,height=320,pixel-aspect-ratio=1/1,format=RGB16',
    '!', 'kmssink', 'driver-name=ili9486', 'force-modesetting=true', 'skip-vsync=false', 'sync=false'
  ]);
  assert.ok(tft.includes('leaky=downstream'));
  assert.ok(tft.includes('max-size-buffers=1'));
  assert.ok(!tft.includes('fbdevsink'));
  assert.ok(tft.every(arg => !arg.includes('framerate=')));

  const tftOnly = pipelineArgs({ source: 'pattern', output: 'tft', tftBackend: 'kms' });
  assert.ok(tftOnly.includes('driver-name=ili9486'));
  assert.ok(!tftOnly.includes('driver-name=vc4'));
  const hdmiOnly = pipelineArgs({ source: 'pattern', output: 'hdmi', tftBackend: 'kms' });
  assert.ok(hdmiOnly.includes('driver-name=vc4'));
  assert.ok(!hdmiOnly.includes('driver-name=ili9486'));
});

test('square mode crops the TFT branch only and drops queued frames', () => {
  const args = pipelineArgs({ source: 'camera', output: 'both', tftBackend: 'square' });
  const baseline = pipelineArgs({ source: 'camera', output: 'both' }, '/dev/fb3');
  const tftStart = args.lastIndexOf('video.');
  assert.deepEqual(args.slice(0, tftStart), baseline.slice(1, baseline.lastIndexOf('video.')));
  const tft = args.slice(tftStart);
  assert.deepEqual(tft.slice(tft.indexOf('videocrop'), tft.indexOf('videocrop') + 3),
    ['videocrop', 'left=280', 'right=280']);
  assert.ok(tft.includes('video/x-raw,format=RGB16,width=320,height=320,pixel-aspect-ratio=1/1'));
  assert.deepEqual(tft.slice(-8), [
    '!', 'appsink', 'name=tft_square', 'max-buffers=1', 'drop=true', 'sync=false',
    'async=false', 'wait-on-eos=false'
  ]);
  assert.ok(tft.includes('leaky=downstream'));

  const hdmiOnly = { source: 'pattern', output: 'hdmi' };
  assert.deepEqual(pipelineArgs({ ...hdmiOnly, tftBackend: 'square' }), pipelineArgs(hdmiOnly));
});

test('square mode letterboxes the whole color chart and grayscale ramp', () => {
  for (const [source, pattern] of [['bars', 'smpte100'], ['gradient', 'gradient']]) {
    const args = pipelineArgs({ source, output: 'both', tftBackend: 'square' });
    assert.ok(args.includes('pattern=' + pattern));
    assert.ok(args.includes('video/x-raw,format=NV12,colorimetry=bt709,width=1280,height=720,framerate=30/1'));
    assert.ok(args.includes('driver-name=vc4'));
    const tft = args.slice(args.lastIndexOf('video.'));
    assert.deepEqual(tft.slice(tft.indexOf('videoscale'), tft.indexOf('videoscale') + 2),
      ['videoscale', 'add-borders=true']);
    assert.ok(!tft.includes('videocrop'));
    assert.ok(tft.includes('video/x-raw,format=RGB16,width=320,height=320,pixel-aspect-ratio=1/1'));
  }
});

async function gstFixture(t) {
  const workspace = await mkdtemp(join(tmpdir(), 'fdbck-well-'));
  const mock = join(workspace, 'gst');
  const pidPath = join(workspace, 'gst.pid');
  const failPath = join(workspace, 'fail');
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await writeFile(mock, `#!/usr/bin/env node
const fs = require('node:fs');
const square = process.argv.includes('name=tft_square');
fs.writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
if (fs.existsSync(${JSON.stringify(failPath)})) {
  console.error(square ? 'ERROR: simulated DRM_MODE_DIRTYFB failure' : 'ERROR: simulated camera failure');
  process.exit(1);
}
console.log(square ? 'FDBCK_TFT_READY' :
  'Got message #5 from element "pipeline0" (state-changed): GstMessageStateChanged, new-state=(GstState)playing;');
setInterval(() => {}, 1000);
`, { mode: 0o700 });
  return { mock, pidPath, failPath };
}

const videoSettings = { source: 'pattern', output: 'hdmi' };

test('square mode starts the native worker and reports a failed partial update', async t => {
  const { mock, failPath, pidPath } = await gstFixture(t);
  const video = createVideo(mock + '-no-gst-launch', mock);
  t.after(() => video.stop());
  const selection = { source: 'pattern', output: 'tft', tftBackend: 'square' };
  await writeFile(failPath, '');
  assert.equal(video.start(selection), true);
  await eventually(() => video.status().state === 'error');
  assert.match(video.status().error, /simulated DRM_MODE_DIRTYFB failure/);
  await rm(failPath);

  assert.equal(video.start(selection), true);
  await eventually(() => video.status().state === 'running');
  assert.equal(video.status().tftBackend, 'square');
  const pid = Number(await readFile(pidPath, 'utf8'));
  await video.stop();
  await eventually(() => video.status().state === 'stopped');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('video worker reports a failure, restarts and releases its process', async t => {
  const { mock, pidPath, failPath } = await gstFixture(t);
  const video = createVideo(mock);
  t.after(() => video.stop());
  await writeFile(failPath, '');
  assert.equal(video.start(videoSettings), true);
  await eventually(() => video.status().state === 'error');
  assert.match(video.status().error, /simulated camera failure/);
  await rm(failPath);

  assert.equal(video.start(videoSettings), true);
  await eventually(() => video.status().state === 'running');
  assert.equal(video.start(videoSettings), false);
  const pid = Number(await readFile(pidPath, 'utf8'));
  await video.stop();
  await eventually(() => video.status().state === 'stopped');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });

  assert.equal(video.start({ source: 'pattern', output: 'tft', tftBackend: 'kms' }), true);
  await eventually(() => video.status().state === 'running');
  assert.equal(video.status().tftBackend, 'kms');
  await video.stop();
  await eventually(() => video.status().state === 'stopped');
});

test('launcher and project recover from video failure and stop child processes', { timeout: 25000 }, async t => {
  let ports;
  try {
    ports = await availablePorts();
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
    t.skip('Loopback sockets are unavailable');
    return;
  }
  const [httpPort, projectPort] = ports;
  const { mock, pidPath, failPath } = await gstFixture(t);
  const entry = fileURLToPath(new URL('../src/launcher.mjs', import.meta.url));
  const launcher = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      FDBCK_LAUNCHER_HOST: '127.0.0.1',
      FDBCK_LAUNCHER_PORT: String(httpPort),
      FDBCK_PROJECT_PORT: String(projectPort),
      FDBCK_GST_LAUNCH: mock
    }
  });
  let logs = '';
  launcher.stdout.on('data', chunk => { logs += chunk; });
  launcher.stderr.on('data', chunk => { logs += chunk; });
  t.after(async () => {
    await terminate(launcher, 6000);
    if (t.signal.aborted) t.diagnostic(logs);
  });
  const base = 'http://127.0.0.1:' + httpPort;
  const projectApi = '/api/projects/fdbck-well';
  const controls = '/projects/fdbck-well/';
  const videoApi = controls + 'api/video';
  const get = path => fetch(base + path, { signal: AbortSignal.timeout(2000) });
  const post = (path, data, extraHeaders) => fetch(base + path, {
    method: 'POST',
    headers: { ...(data && { 'Content-Type': 'application/json' }), ...extraHeaders },
    body: data && JSON.stringify(data),
    signal: AbortSignal.timeout(6500)
  });
  const projectState = async () => (await (await get('/api/projects')).json())[0].state;
  const videoStatus = async () => (await get(videoApi)).json();

  await eventually(async () => {
    try {
      return (await get('/')).ok;
    } catch {
      return false;
    }
  });
  assert.equal(await projectState(), 'stopped');
  assert.equal((await get(controls)).status, 503);
  assert.equal((await post(projectApi + '/start', null, { Origin: 'http://elsewhere.test' })).status, 403);
  assert.equal((await post(projectApi + '/start')).status, 202);
  assert.equal((await post(projectApi + '/start')).status, 202);
  await eventually(async () => await projectState() === 'running');
  assert.match(await (await get(controls)).text(), /Видеотест/);
  assert.equal((await get(controls + 'project.js')).status, 200);
  assert.equal((await get('/ui.js')).status, 200);
  assert.equal((await post(videoApi + '/start', { source: 'invalid' })).status, 400);
  assert.equal((await post(videoApi + '/start', { ...videoSettings, tftBackend: 'invalid' })).status, 400);

  await writeFile(failPath, '');
  assert.equal((await post(videoApi + '/start', videoSettings)).status, 202);
  await eventually(async () => (await videoStatus()).state === 'error');
  assert.match((await videoStatus()).error, /simulated camera failure/);
  assert.equal(await projectState(), 'running');
  await rm(failPath);

  assert.equal((await post(videoApi + '/start', videoSettings)).status, 202);
  await eventually(async () => (await videoStatus()).state === 'running');
  assert.equal((await videoStatus()).tftBackend, 'fbdev');
  assert.equal((await post(videoApi + '/start', videoSettings)).status, 409);
  const firstPid = Number(await readFile(pidPath, 'utf8'));
  assert.equal((await post(videoApi + '/stop')).status, 202);
  await eventually(async () => (await videoStatus()).state === 'stopped');
  assert.throws(() => process.kill(firstPid, 0), { code: 'ESRCH' });

  assert.equal((await post(videoApi + '/start', videoSettings)).status, 202);
  await eventually(async () => (await videoStatus()).state === 'running');
  const secondPid = Number(await readFile(pidPath, 'utf8'));
  assert.equal((await post(projectApi + '/stop')).status, 202);
  await eventually(async () => await projectState() === 'stopped');
  assert.throws(() => process.kill(secondPid, 0), { code: 'ESRCH' });
  assert.equal((await get(videoApi)).status, 503);
});
