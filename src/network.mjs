import { createConnection } from 'node:net';
import { hostname } from 'node:os';
import { json, readJson } from './http.mjs';

const socketPath = '/run/fdbck-network/control.sock';
const hotspotAddress = '192.168.4.1';
const localHostname = hostname().toLowerCase();
const routes = new Map([
  ['GET /api/network', 'status'],
  ['POST /api/network/hotspot', 'hotspot'],
  ['POST /api/network/connect', 'connect'],
  ['POST /api/network/scan', 'scan']
]);

function address(value) {
  return value?.replace(/^::ffff:/, '');
}

function trustedHost(request) {
  const name = request.headers.host?.toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return name && [
    localHostname, localHostname + '.local', 'rpi-projects.local', 'localhost',
    address(request.socket.localAddress)
  ].includes(name);
}

function fromHotspot(request) {
  return address(request.socket.localAddress) === hotspotAddress &&
    address(request.socket.remoteAddress)?.startsWith('192.168.4.');
}

export function sendNetworkCommand(command) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(4500, () => socket.destroy(new Error('Network service timed out')));
    socket.on('error', reject);
    socket.on('connect', () => socket.end(JSON.stringify(command) + '\n'));
    socket.on('data', chunk => {
      response += chunk;
      if (response.length > 65536) socket.destroy(new Error('Network response is too large'));
    });
    socket.on('end', () => {
      try {
        const reply = JSON.parse(response);
        if (!Number.isInteger(reply.status) || reply.status < 200 || reply.status > 599) {
          throw new Error('Invalid network status');
        }
        resolve(reply);
      } catch (error) {
        reject(error);
      }
    });
  });
}

export async function networkRoute(request, response, path, send = sendNetworkCommand) {
  const action = routes.get(request.method + ' ' + path);
  if (!action) return json(response, 404, { error: 'Команда Wi-Fi не найдена.' });
  if (!trustedHost(request) ||
      (request.method === 'POST' && request.headers.origin !== 'http://' + request.headers.host)) {
    return json(response, 403, { error: 'Откройте настройки с адреса Raspberry Pi.' });
  }
  const hotspot = fromHotspot(request);
  if ((action === 'connect' || action === 'scan') && !hotspot) {
    return json(response, 403, { error: 'Подключитесь к точке fdbck-well-setup.' });
  }

  const command = { action };
  if (action === 'connect' || action === 'hotspot') {
    const body = await readJson(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json(response, 400, { error: 'Некорректные данные Wi-Fi.' });
    }
    command.password = body.password;
    if (action === 'connect') {
      command.ssid = body.ssid;
      command.security = body.security;
      command.hidden = body.hidden;
    }
  }
  try {
    const reply = await send(command);
    if (action === 'status' && reply.status === 200) {
      const { networks, scanError, scanning, ...network } = reply.body;
      return json(response, 200, {
        ...network, fromHotspot: !!hotspot,
        networks: hotspot ? networks : [],
        scanError: hotspot ? scanError : null,
        scanning: hotspot ? scanning : false
      });
    }
    return json(response, reply.status, reply.body);
  } catch {
    return json(response, 503, { error: 'Сетевой сервис недоступен. Проверьте fdbck-network.service.' });
  }
}
