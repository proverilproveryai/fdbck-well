import { readFileSync } from 'node:fs';

export function json(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  response.end(JSON.stringify(value));
}

export function asset(name, type) {
  const contents = readFileSync(new URL('../public/' + name, import.meta.url));
  return response => {
    response.writeHead(200, {
      'Content-Type': type + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(contents);
  };
}

export async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    return undefined;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length <= 1024) chunks.push(chunk);
  }
  if (length > 1024) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

export function createHandler(route) {
  return async (request, response) => {
    try {
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) {
        return json(response, 400, { error: 'Некорректный адрес.' });
      }
      const url = new URL(request.url, 'http://localhost');
      await route(request, response, url);
    } catch (error) {
      console.error(error);
      if (response.headersSent) return response.destroy();
      json(response, 500, { error: 'Ошибка сервера. Подробности в журнале.' });
    }
  };
}
