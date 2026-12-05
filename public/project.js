import { get, poll, post, showError, showState } from '/ui.js';

const start = document.querySelector('#start');
const stop = document.querySelector('#stop');
const source = document.querySelector('#source');
const output = document.querySelector('#output');
const tftField = document.querySelector('#tft-backend-field');
const tftBackend = document.querySelector('#tft-backend');
const controls = [start, stop, source, output, tftBackend];
const videoUrl = './api/video';
let busy = false;
let initial = true;
let revision = 0;

function render(video) {
  showState(video.state);
  showError(video.error);
  const ready = ['stopped', 'error'].includes(video.state);
  if (initial || !ready) {
    source.value = video.source;
    output.value = video.output;
    tftBackend.value = video.tftBackend;
    initial = false;
  }
  source.disabled = !ready;
  output.disabled = !ready;
  tftBackend.disabled = !ready;
  tftField.hidden = output.value === 'hdmi';
  start.disabled = !ready;
  stop.disabled = !['running', 'starting'].includes(video.state);
}

async function refresh() {
  if (busy) return;
  const expectedRevision = revision;
  try {
    const video = await get(videoUrl);
    if (expectedRevision === revision) render(video);
  } catch (error) {
    if (expectedRevision !== revision) return;
    showState('unavailable');
    showError(error.message);
    for (const control of controls) control.disabled = true;
    initial = true;
  }
}

async function change(action, config) {
  busy = true;
  revision++;
  for (const control of controls) control.disabled = true;
  try {
    render(await post(videoUrl + '/' + action, config));
  } catch (error) {
    showError(error.message);
  } finally {
    busy = false;
  }
}

output.addEventListener('change', () => { tftField.hidden = output.value === 'hdmi'; });
document.querySelector('#controls').addEventListener('submit', event => {
  event.preventDefault();
  if (!busy) {
    void change('start', { source: source.value, output: output.value, tftBackend: tftBackend.value });
  }
});
stop.addEventListener('click', () => void change('stop'));
void poll(refresh);
