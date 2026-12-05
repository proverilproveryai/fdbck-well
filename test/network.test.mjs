import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { networkRoute } from '../src/network.mjs';

async function submit({ path = 'connect', host = '192.168.4.1:8765', origin = 'http://' + host,
  local = '::ffff:192.168.4.1', remote = '::ffff:192.168.4.2', method = 'POST', payload = {} } = {}) {
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), {
    method, headers: { host, origin, 'content-type': 'application/json' },
    socket: { localAddress: local, remoteAddress: remote }
  });
  let status;
  let body;
  let forwarded;
  const response = {
    writeHead(code) { status = code; },
    end(value) { body = JSON.parse(value); }
  };
  await networkRoute(request, response, '/api/network' + (path ? '/' + path : ''), command => {
    forwarded = command;
    return Promise.resolve({
      status: method === 'POST' ? 202 : 200,
      body: { mode: 'hotspot', networks: [{ ssid: 'home' }], scanning: false }
    });
  });
  return { status, body, forwarded };
}

test('network credentials are sent from the hotspot with a matching origin only', async () => {
  const payload = { ssid: 'home', security: 'wpa2', password: 'passphrase', action: 'hotspot' };
  const result = await submit({ payload });
  assert.equal(result.status, 202);
  assert.equal(result.forwarded.action, 'connect');
  assert.equal(result.forwarded.password, 'passphrase');
  assert.equal(result.body.password, undefined);
  assert.equal((await submit({ origin: 'http://elsewhere.test' })).status, 403);
  assert.equal((await submit({ host: 'elsewhere.test' })).status, 403);
  assert.equal((await submit({ remote: '10.0.0.2' })).status, 403);
  assert.equal((await submit({ host: '10.0.0.3:8765', local: '10.0.0.3', remote: '10.0.0.2' })).status, 403);
});

test('the LAN can request hotspot activation but cannot read the scan results', async () => {
  const lan = { host: '10.0.0.3:8765', local: '10.0.0.3', remote: '10.0.0.2' };
  const hotspot = await submit({ ...lan, path: 'hotspot', payload: { password: 'setup-password' } });
  assert.deepEqual(hotspot.forwarded, { action: 'hotspot', password: 'setup-password' });
  const status = await submit({ ...lan, path: '', method: 'GET' });
  assert.equal(status.status, 200);
  assert.deepEqual(status.body.networks, []);
  assert.equal((await submit({ ...lan, path: 'scan' })).status, 403);
});
