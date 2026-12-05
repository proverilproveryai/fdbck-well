import { fork } from 'node:child_process';
import { createServer, request as upstreamRequest } from 'node:http';
import { fileURLToPath } from 'node:url';
import { asset, createHandler, json } from './http.mjs';
import { networkRoute } from './network.mjs';
import { terminate } from './process.mjs';

const port = Number(process.env.FDBCK_LAUNCHER_PORT ?? 8765);
const host = process.env.FDBCK_LAUNCHER_HOST ?? '::';
const projectPort = Number(process.env.FDBCK_PROJECT_PORT ?? 8766);
const project = {
  id: 'fdbck-well',
  title: 'fdbck-well',
  path: '/projects/fdbck-well/',
  entry: fileURLToPath(new URL('./project.mjs', import.meta.url))
};
const page = asset('launcher.html', 'text/html');
const script = asset('launcher.js', 'text/javascript');
const network = asset('network.js', 'text/javascript');
const ui = asset('ui.js', 'text/javascript');
const style = asset('style.css', 'text/css');

let child;
let state = 'stopped';
let failure = null;
let shuttingDown = false;

function projectStatus() {
  return { id: project.id, title: project.title, url: project.path, state, error: failure };
}

function start() {
  if (shuttingDown || child) return;
  state = 'starting';
  failure = null;
  const instance = fork(project.entry, [String(projectPort)], {
    stdio: 'inherit',
    detached: true
  });
  child = instance;

  const timeout = setTimeout(() => {
    if (state !== 'starting') return;
    failure = 'Сервер проекта не ответил вовремя.';
    state = 'stopping';
    void terminate(instance, 5000);
  }, 8000);

  instance.on('message', message => {
    if (state === 'starting' && message?.type === 'ready') {
      clearTimeout(timeout);
      state = 'running';
    }
  });
  instance.once('error', error => {
    console.error('Project process:', error);
    if (state !== 'stopping') failure = 'Не удалось запустить сервер проекта.';
  });
  instance.once('close', (code, signal) => {
    clearTimeout(timeout);
    if (instance.pid) {
      try {
        process.kill(-instance.pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') console.error('Project process group:', error);
      }
    }
    if (state !== 'stopping' && failure === null) {
      failure = 'Сервер проекта завершился (' + (signal ?? code) + '). Смотрите журнал.';
    }
    child = undefined;
    state = failure ? 'error' : 'stopped';
  });
}

async function stop() {
  if (child && state !== 'stopping') {
    state = 'stopping';
    failure = null;
    await terminate(child, 5000);
  }
}

function proxy(request, response, path) {
  const headers = {};
  for (const name of ['content-type', 'content-length']) {
    if (request.headers[name] !== undefined) headers[name] = request.headers[name];
  }
  const upstream = upstreamRequest({
    hostname: '127.0.0.1',
    port: projectPort,
    method: request.method,
    path,
    headers
  });
  upstream.setTimeout(8000, () => upstream.destroy(new Error('Project request timed out')));
  upstream.on('response', remote => {
    response.writeHead(remote.statusCode, remote.headers);
    remote.on('error', error => response.destroy(error));
    remote.pipe(response);
  });
  upstream.on('error', () => {
    if (response.headersSent) response.destroy();
    else json(response, 502, { error: 'Сервер проекта недоступен.' });
  });
  response.on('close', () => {
    if (!response.writableFinished) upstream.destroy();
  });
  request.pipe(upstream);
}

const server = createServer(createHandler((request, response, url) => {
  const { method, headers } = request;
  const path = url.pathname;
  if (method === 'POST' && headers.origin && headers.origin !== 'http://' + headers.host) {
    return json(response, 403, { error: 'Запрос с другого сайта.' });
  }
  if (method === 'GET') {
    if (path === '/') return page(response);
    if (path === '/launcher.js') return script(response);
    if (path === '/network.js') return network(response);
    if (path === '/ui.js') return ui(response);
    if (path === '/style.css') return style(response);
    if (path === '/api/projects') return json(response, 200, [projectStatus()]);
  }
  if (path === '/api/network' || path.startsWith('/api/network/')) {
    return networkRoute(request, response, path);
  }
  if (method === 'POST' && path === '/api/projects/' + project.id + '/start') {
    if (shuttingDown || state === 'stopping') {
      return json(response, 409, { error: 'Проект останавливается.' });
    }
    start();
    return json(response, 202, projectStatus());
  }
  if (method === 'POST' && path === '/api/projects/' + project.id + '/stop') {
    void stop();
    return json(response, 202, projectStatus());
  }
  if (path.startsWith(project.path) && (method === 'GET' || method === 'POST')) {
    if (state !== 'running') return json(response, 503, { error: 'Проект не запущен.' });
    const projectPath = '/' + path.slice(project.path.length);
    return proxy(request, response, projectPath + url.search);
  }
  return json(response, 404, { error: 'Страница не найдена.' });
}));

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  server.closeAllConnections();
  if (child) await terminate(child, 5000);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
server.listen(port, host, () => console.log('Project launcher listening on port ' + port));
