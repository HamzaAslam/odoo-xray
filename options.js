'use strict';

const elList  = document.getElementById('list');
const elEmpty = document.getElementById('empty');
const elInput = document.getElementById('origin');
const elMsg   = document.getElementById('msg');

/** Chrome match patterns must not contain a port — host only. */
function toPattern(input) {
  const raw = input.trim();
  if (!raw) return null;
  let u;
  try {
    u = new URL(/^https?:\/\//.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname) return null;
  return `${u.protocol}//${u.hostname}/*`;
}

async function render() {
  const { origins = [] } = await chrome.permissions.getAll();
  const hosts = origins.filter((o) => /^https?:\/\//.test(o)).sort();

  elList.innerHTML = '';
  elEmpty.classList.toggle('hidden', hosts.length > 0);

  for (const pattern of hosts) {
    const li = document.createElement('li');
    const host = document.createElement('span');
    host.className = 'host';
    host.textContent = pattern;

    const btn = document.createElement('button');
    btn.textContent = 'Revoke';
    btn.addEventListener('click', async () => {
      await chrome.permissions.remove({ origins: [pattern] });
      render();
    });

    li.append(host, btn);
    elList.appendChild(li);
  }
}

document.getElementById('add').addEventListener('click', async () => {
  const pattern = toPattern(elInput.value);
  if (!pattern) {
    elMsg.textContent = 'Enter a valid http(s) host, e.g. https://erp.example.com';
    return;
  }
  try {
    const granted = await chrome.permissions.request({ origins: [pattern] });
    elMsg.textContent = granted ? `Enabled ${pattern}` : 'Permission was not granted.';
    if (granted) elInput.value = '';
  } catch (err) {
    elMsg.textContent = `Could not request permission: ${err.message}`;
  }
  render();
});

elInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('add').click();
});

chrome.permissions.onAdded.addListener(render);
chrome.permissions.onRemoved.addListener(render);

render();
