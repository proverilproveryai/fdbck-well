import { get, poll, post } from './ui.js';

const elements = Object.fromEntries([
  'network-state', 'network-error', 'hotspot-form', 'hotspot-password',
  'wifi-setup', 'wifi-scan', 'wifi-networks', 'wifi-form', 'wifi-ssid',
  'wifi-security', 'wifi-password-label', 'wifi-password', 'wifi-hidden', 'wifi-instructions'
].map(id => [id, document.getElementById(id)]));

const state = elements['network-state'];
const hotspotForm = elements['hotspot-form'];
const wifiForm = elements['wifi-form'];
const wifiNetworks = elements['wifi-networks'];
const wifiSecurity = elements['wifi-security'];
const wifiPassword = elements['wifi-password'];
const statusNames = {
  waiting: 'Ожидание сети…', hotspot: 'Точка настройки', connected: 'Подключено',
  switching: 'Переключение…', error: 'Ошибка Wi-Fi'
};
const setupUrl = 'http://192.168.4.1:8765';
const lanUrl = 'http://rpi-projects.local:8765';
let pending = false;
let revision = 0;
let optionList = '';
let hint = null;
let actionError = null;

function message(element, value) {
  const text = value ?? '';
  if (element.textContent !== text) element.textContent = text;
  element.hidden = !text;
}

function setOptions(networks) {
  const options = JSON.stringify(networks);
  if (options === optionList) return;
  optionList = options;
  const previous = wifiNetworks.value;
  wifiNetworks.replaceChildren(new Option('Ввести имя вручную', ''));
  for (const { ssid, security, strength } of networks) {
    const type = { wpa2: 'WPA2', open: 'открытая', unsupported: 'защита не поддерживается' };
    const option = new Option(ssid + ' · ' + strength + '% · ' + type[security], JSON.stringify({ ssid, security }));
    option.disabled = security === 'unsupported';
    wifiNetworks.add(option);
  }
  if (Array.from(wifiNetworks.options).some(option => option.value === previous)) wifiNetworks.value = previous;
}

function render(network) {
  const { mode, fromHotspot, ssid, address, error, scanError, scanning, networks } = network;
  const label = mode === 'connected'
    ? [statusNames[mode], ssid, address].filter(Boolean).join(' · ')
    : statusNames[mode];
  if (state.textContent !== label) state.textContent = label;
  state.dataset.state = mode === 'connected' || mode === 'hotspot' ? 'running' : mode;
  hotspotForm.hidden = fromHotspot || mode === 'hotspot' || mode === 'switching';
  elements['wifi-setup'].hidden = !fromHotspot || mode !== 'hotspot';
  elements['wifi-scan'].disabled = scanning;
  setOptions(networks);

  if (mode === 'hotspot' && fromHotspot && error) hint = null;
  if (mode === 'connected' && !fromHotspot && hint) {
    hint = 'Pi подключена' + (address ? ' · ' + address : '') + '.';
  }
  const instructions = mode === 'hotspot' && !fromHotspot
    ? 'Подключитесь к fdbck-well-setup и откройте ' + setupUrl + '.'
    : hint;
  message(elements['wifi-instructions'], instructions);
  message(elements['network-error'], actionError ?? error ?? scanError);
}

async function refresh() {
  if (pending) return;
  const expected = revision;
  try {
    const network = await get('/api/network');
    if (expected === revision) render(network);
  } catch (error) {
    if (expected !== revision) return;
    state.textContent = 'Нет связи с Pi';
    state.dataset.state = 'error';
    if (!hint) message(elements['network-error'], error.message);
  }
}

async function change(action, data, form) {
  if (pending) return;
  pending = true;
  revision++;
  actionError = null;
  const button = form?.querySelector('button') ?? elements['wifi-scan'];
  button.disabled = true;
  try {
    await post('/api/network/' + action, data);
    if (action === 'connect') {
      hint = 'Переключитесь на ту же сеть Wi-Fi и откройте ' + lanUrl +
        '. Если Pi не подключится, снова выберите fdbck-well-setup и откройте ' + setupUrl + '.';
      wifiPassword.value = '';
    } else if (action === 'hotspot') {
      hint = 'Подключитесь к fdbck-well-setup и откройте ' + setupUrl + '.';
      elements['hotspot-password'].value = '';
    }
    if (action !== 'scan') {
      state.textContent = 'Переключение…';
      if (form === hotspotForm) hotspotForm.hidden = true;
      if (form === wifiForm) elements['wifi-setup'].hidden = true;
    }
    message(elements['wifi-instructions'], hint);
    message(elements['network-error'], null);
  } catch (error) {
    actionError = error.message;
    message(elements['network-error'], actionError);
  } finally {
    if (action !== 'scan' || actionError) button.disabled = false;
    pending = false;
  }
}

function updateSecurity() {
  const protectedNetwork = wifiSecurity.value === 'wpa2';
  elements['wifi-password-label'].hidden = !protectedNetwork;
  wifiPassword.required = protectedNetwork;
}

wifiSecurity.addEventListener('change', updateSecurity);
wifiNetworks.addEventListener('change', () => {
  if (!wifiNetworks.value) return;
  const { ssid, security } = JSON.parse(wifiNetworks.value);
  elements['wifi-ssid'].value = ssid;
  wifiSecurity.value = security;
  elements['wifi-hidden'].checked = false;
  updateSecurity();
});
elements['wifi-scan'].addEventListener('click', () => void change('scan', {}));
hotspotForm.addEventListener('submit', event => {
  event.preventDefault();
  void change('hotspot', { password: elements['hotspot-password'].value }, hotspotForm);
});
wifiForm.addEventListener('submit', event => {
  event.preventDefault();
  void change('connect', {
    ssid: elements['wifi-ssid'].value,
    security: wifiSecurity.value,
    password: wifiSecurity.value === 'wpa2' ? wifiPassword.value : '',
    hidden: elements['wifi-hidden'].checked
  }, wifiForm);
});

updateSecurity();
void poll(refresh);
