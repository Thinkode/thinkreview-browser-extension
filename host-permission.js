// host-permission.js
// Small window the portal opens during setup for a company's own Git server. Browsers only
// show the host permission prompt from an extension page after a click, so the portal cannot
// ask for it directly. The server comes in the page address and is checked again here.

import { isServerAllowed, rememberServerAllowed, selfHostedTarget } from './utils/self-hosted-access.js';

const CLOSE_DELAY_MS = 1500;

const titleEl = document.getElementById('title');
const introEl = document.getElementById('intro');
const allowBtn = document.getElementById('allow-btn');
const statusEl = document.getElementById('status');

const params = new URLSearchParams(window.location.search);
const target = selfHostedTarget(params.get('platform'), params.get('server'));

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.className = kind ? `status ${kind}` : 'status';
}

/** The same record the extension settings keep when a domain is added there. Never blocks. */
function recordCustomDomain() {
  import('./services/cloud-service.js')
    .then(({ CloudService }) => CloudService.trackCustomDomains(target.origin, 'add'))
    .catch(() => {});
}

async function finishAllowed() {
  allowBtn.hidden = true;
  setStatus(`✓ ${target.host} allowed. You can go back to ThinkReview.`, 'ok');
  try {
    const added = await rememberServerAllowed(target);
    if (added) recordCustomDomain();
  } catch (_) {
    setStatus(`Allowed, but ${target.host} could not be saved. Add it in the ThinkReview settings.`, 'error');
    return;
  }
  setTimeout(() => window.close(), CLOSE_DELAY_MS);
}

if (!target) {
  introEl.textContent = 'This server address cannot be used. Go back to ThinkReview and check it.';
} else {
  document.title = `Allow ThinkReview on ${target.host}`;
  titleEl.textContent = `Allow ThinkReview on ${target.host}`;
  introEl.textContent = `ThinkReview needs access to ${target.host} (${target.label}) to show the review button on your pull requests there. Your browser will ask you to confirm.`;
  allowBtn.textContent = `Allow ${target.host}`;
  allowBtn.hidden = false;

  allowBtn.addEventListener('click', async () => {
    allowBtn.disabled = true;
    setStatus('');
    let granted = false;
    try {
      // Firefox: permissions.request must run before any other await (user-gesture stack).
      granted = await chrome.permissions.request({ origins: [target.pattern] });
    } catch (_) {
      granted = false;
    }
    if (granted) {
      await finishAllowed();
      return;
    }
    allowBtn.disabled = false;
    setStatus(`Not allowed. The review button cannot appear on ${target.host} without it.`, 'error');
  });

  isServerAllowed(target)
    .then((allowed) => { if (allowed) finishAllowed(); })
    .catch(() => {});
}
