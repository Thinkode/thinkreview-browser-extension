// bitbucket-permission.js
// Small window the portal opens during onboarding. Browsers only show the host permission
// prompt from an extension page after a click, so the portal cannot ask for it directly.

const BITBUCKET_ORIGINS = ['https://bitbucket.org/*', 'https://api.bitbucket.org/*'];
const CLOSE_DELAY_MS = 1500;

const allowBtn = document.getElementById('allow-btn');
const statusEl = document.getElementById('status');

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.className = kind ? `status ${kind}` : 'status';
}

async function finishAllowed() {
  allowBtn.hidden = true;
  setStatus('✓ Bitbucket allowed. You can go back to ThinkReview.', 'ok');
  try {
    await chrome.storage.local.set({ bitbucketAllowed: true });
    // Registers the content script and loads it into Bitbucket tabs that are already open.
    chrome.runtime.sendMessage({ type: 'UPDATE_CONTENT_SCRIPTS' }, () => void chrome.runtime.lastError);
  } catch (_) {
    // permissions.onAdded in the background also updates the content scripts.
  }
  setTimeout(() => window.close(), CLOSE_DELAY_MS);
}

allowBtn.addEventListener('click', async () => {
  allowBtn.disabled = true;
  setStatus('');
  let granted = false;
  try {
    // Firefox: permissions.request must run before any other await (user-gesture stack).
    granted = await chrome.permissions.request({ origins: BITBUCKET_ORIGINS });
  } catch (_) {
    granted = false;
  }
  if (granted) {
    await finishAllowed();
    return;
  }
  allowBtn.disabled = false;
  setStatus('Not allowed. The review button cannot appear on Bitbucket without it.', 'error');
});

chrome.permissions.contains({ origins: BITBUCKET_ORIGINS })
  .then((allowed) => { if (allowed) finishAllowed(); })
  .catch(() => {});
