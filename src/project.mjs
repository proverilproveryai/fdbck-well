import { createServer } from 'node:http';
import { asset, createHandler, json, readJson } from './http.mjs';
import { createVideo } from './video.mjs';

const host = '127.0.0.1';
const port = Number(process.argv[2] ?? 8766);
const video = createVideo();
const page = asset('project.html', 'text/html');
const script = asset('project.js', 'text/javascript');
let shuttingDown = false;

const server = createServer(createHandler(async (request, response, url) => {
  const path = url.pathname;
  if (request.method === 'GET') {
    if (path === '/') return page(response);
    if (path === '/project.js') return script(response);
    if (path === '/api/video') return json(response, 200, video.status());
  }
  if (request.method === 'POST' && path === '/api/video/start') {
    const config = await readJson(request);
    const { source, output, tftBackend = 'fbdev' } = config ?? {};
    if (!['camera', 'pattern', 'bars', 'gradient'].includes(source) || !['both', 'tft', 'hdmi'].includes(output)) {
      return json(response, 400, { error: 'Выберите источник и видеовыход.' });
    }
    if (!['fbdev', 'kms', 'square'].includes(tftBackend)) {
      return json(response, 400, { error: 'Выберите режим вывода на TFT.' });
    }
    if (shuttingDown || !video.start({ source, output, tftBackend })) {
      return json(response, 409, { error: 'Видеопроцесс уже запущен или останавливается.' });
    }
    return json(response, 202, video.status());
  }
  if (request.method === 'POST' && path === '/api/video/stop') {
    void video.stop();
    return json(response, 202, video.status());
  }
  return json(response, 404, { error: 'Страница не найдена.' });
}));

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  server.closeAllConnections();
  await video.stop();
  if (process.connected) process.disconnect();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('disconnect', shutdown);
server.listen(port, host, () => {
  console.log('fdbck-well controls on ' + host + ':' + port);
  if (process.connected) process.send({ type: 'ready' });
});
