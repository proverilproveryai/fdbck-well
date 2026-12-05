const labels = {
  stopped: 'Остановлен',
  starting: 'Запуск…',
  running: 'Работает',
  stopping: 'Остановка…',
  error: 'Ошибка',
  unavailable: 'Недоступен'
};

async function request(url, options) {
  const response = await fetch(url, { signal: AbortSignal.timeout(6000), ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

export function get(url) {
  return request(url);
}

export function post(url, data) {
  return request(url, {
    method: 'POST',
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data ? JSON.stringify(data) : undefined
  });
}

export async function poll(refresh) {
  await refresh();
  setTimeout(() => void poll(refresh), 1000);
}

export function showState(value) {
  const state = document.querySelector('#state');
  const label = labels[value];
  if (state.textContent !== label) state.textContent = label;
  state.dataset.state = value;
}

export function showError(message) {
  const error = document.querySelector('#error');
  const text = message ?? '';
  if (error.textContent !== text) error.textContent = text;
  error.hidden = !text;
}
