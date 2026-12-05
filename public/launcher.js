import { get, poll, post, showError, showState } from './ui.js';

const start = document.querySelector('#start');
const stop = document.querySelector('#stop');
const open = document.querySelector('#open');
const projectsUrl = '/api/projects';
let busy = false;
let revision = 0;

function render(project) {
  showState(project.state);
  showError(project.error);
  start.disabled = !['stopped', 'error'].includes(project.state);
  stop.disabled = !['running', 'starting'].includes(project.state);
  open.hidden = project.state !== 'running';
  open.href = project.url;
}

async function refresh() {
  if (busy) return;
  const expectedRevision = revision;
  try {
    const [project] = await get(projectsUrl);
    if (expectedRevision === revision) render(project);
  } catch (error) {
    if (expectedRevision !== revision) return;
    showState('unavailable');
    showError(error.message);
    start.disabled = true;
    stop.disabled = true;
    open.hidden = true;
  }
}

async function change(action) {
  busy = true;
  revision++;
  start.disabled = true;
  stop.disabled = true;
  try {
    render(await post(projectsUrl + '/fdbck-well/' + action));
  } catch (error) {
    showError(error.message);
  } finally {
    busy = false;
  }
}

start.addEventListener('click', () => void change('start'));
stop.addEventListener('click', () => void change('stop'));
void poll(refresh);
